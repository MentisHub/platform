import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Docker from 'dockerode';

@Injectable()
export class DockerService implements OnModuleInit {
  private readonly logger: Logger = new Logger(DockerService.name);
  private docker: Docker;

  private readonly backendInternalUrl: string;
  private readonly otelInternalUrl: string;
  private readonly superlinkHostname: string;
  private readonly superexecImage: string;
  private readonly nativeSuperexecImage: string | undefined;

  constructor(private readonly configService: ConfigService) {
    this.backendInternalUrl = configService.getOrThrow<string>(
      'BACKEND_INTERNAL_URL',
    );
    this.otelInternalUrl =
      configService.getOrThrow<string>('OTEL_INTERNAL_URL');
    this.superlinkHostname =
      configService.getOrThrow<string>('SUPERLINK_HOST') + ':9091';
    this.superexecImage =
      configService.get<string>('FL_APP_IMAGE') ?? 'mentishub/fl-app:latest';
    this.nativeSuperexecImage =
      configService.get<string>('FL_APP_NATIVE_IMAGE');
  }

  onModuleInit() {
    const dockerSocket = this.configService.getOrThrow<string>('DOCKER_SOCKET');
    this.docker = new Docker({ socketPath: dockerSocket });
    this.logger.log(
      { action: 'init', socketPath: dockerSocket },
      'Docker initialized',
    );
  }

  async startSuperExecContainer(
    trainingRunId: string,
    nodePsk: string,
    condition?: string,
  ): Promise<string> {
    const containerName = `serverapp-${trainingRunId.slice(0, 8)}`;

    try {
      const existingContainer = this.docker.getContainer(containerName);
      const info = await existingContainer.inspect();

      if (info.State.Running) {
        return containerName;
      }

      await existingContainer.remove({ force: true });
    } catch {
      // Container doesn't exist, continue
    }

    const image =
      condition === 'C0' || condition === 'C2'
        ? this.nativeSuperexecImage
        : this.superexecImage;
    if (!image || ((condition === 'C0' || condition === 'C2') && !/^sha256:[0-9a-f]{64}$/.test(image))) {
      throw new Error('A pinned native ServerApp image is required for C0/C2');
    }
    await this.ensureImage(image);
    const imageInfo = await this.docker.getImage(image).inspect();
    const runtimeInstallation =
      imageInfo.Config.Labels?.['mentishub.runtime-dependency-installation'] ??
      'true';
    if (runtimeInstallation !== 'true' && runtimeInstallation !== 'false') {
      throw new Error('Invalid image runtime dependency installation policy');
    }

    const container = await this.docker.createContainer({
      name: containerName,
      Image: image,
      Env: [
        `NODE_PSK=${nodePsk}`,
        `BACKEND_URL=${this.backendInternalUrl}/v1`,
        `OTEL_EXPORTER_OTLP_ENDPOINT=${this.otelInternalUrl}`,
        `UV_CACHE_DIR=/app/.cache/uv`,
        ...(runtimeInstallation === 'true' ? ['UV_TORCH_BACKEND=cpu'] : []),
      ],
      Cmd: [
        'flower-superexec',
        '--plugin-type',
        'serverapp',
        '--appio-api-address',
        `${this.superlinkHostname}`,
        ...(runtimeInstallation === 'true'
          ? ['--allow-runtime-dependency-installation']
          : []),
        '--insecure',
      ],
      HostConfig: {
        NetworkMode: 'mentishub-network',
        Dns: ['1.1.1.1', '8.8.8.8'],
        Binds: [
          'mentishub-uv-cache:/app/.cache/uv',
          'mentishub-flwr-serverapp:/app/.flwr',
        ],
        RestartPolicy: {
          Name: 'on-failure',
          MaximumRetryCount: 3,
        },
      },
      Labels: {
        'mentishub.service': 'superexec',
        'mentishub.type': 'serverapp',
        'mentishub.training-run-id': trainingRunId,
      },
    });

    await container.start();

    this.logger.debug(
      {
        action: 'container.started',
        containerName,
        trainingRunId,
      },
      'SuperExec container started',
    );
    return containerName;
  }

  private async ensureImage(image: string): Promise<void> {
    try {
      await this.docker.getImage(image).inspect();
      return;
    } catch {
      // Pull only when the configured image is not available locally.
    }

    this.logger.log(
      { action: 'image.pull', image },
      'Configured SuperExec image is not available locally; pulling it',
    );

    await new Promise<void>((resolve, reject) => {
      this.docker.pull(image, (error, stream) => {
        if (error || !stream) {
          reject(error ?? new Error('Docker image pull did not return a stream'));
          return;
        }

        this.docker.modem.followProgress(stream, (progressError) => {
          if (progressError) {
            reject(progressError);
            return;
          }
          resolve();
        });
      });
    });
  }

  async stopSuperExecContainer(containerName: string): Promise<void> {
    const container = this.docker.getContainer(containerName);
    await container.stop({ t: 10 });
    await container.remove({ force: true });

    this.logger.debug(
      { action: 'container.removed', containerName },
      'SuperExec container stopped and removed',
    );
  }
}
