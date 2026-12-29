# Documento de Definição da Arquitetura

## 1. Diagrama Arquitetural

```mermaid
flowchart TB
    subgraph ExternalNodes["Nós Externos"]
        SN1["SuperNode 1\n(ClientApp)"]
        SN2["SuperNode 2\n(ClientApp)"]
    end

    subgraph FlowerLayer["Flower"]
        SL["SuperLink\n:9091–9093"]
        SA["ServerApp\n(container Docker)"]
        SA <--> SL
        SN1 -- mTLS --> SL
        SN2 -- mTLS --> SL
    end

    subgraph PlatformLayer["Platform"]
        FE["Frontend\nNext.js :3001"]
        BE["Backend\nNestJS :3000"]
        FE -- REST --> BE
    end

    subgraph SupabaseLayer["Supabase"]
        PG[("PostgreSQL")]
        AUTH["GoTrue Auth\n:9999"]
        STOR["Storage\n(bucket: fab)"]
        KONG["Kong Gateway\n:8000"]
        KONG --> AUTH
        KONG --> PG
    end

    subgraph ObsLayer["Observabilidade"]
        OTEL["OTel Collector\n:4317 mTLS / :4318"]
        PROM["Prometheus\n:9090"]
        GRAF["Grafana\n:3006"]
        OTEL --> PROM
        PROM --> GRAF
    end

    FE -- "JWT (Supabase)" --> AUTH

    BE -- "Prisma (SQL)" --> PG
    BE -- "Storage API" --> STOR
    BE -- "JWT validation" --> AUTH

    BE -- "gRPC (orquestração)" --> SL
    SL -- "StreamEvents gRPC" --> BE

    BE -- "dockerode" --> SA

    SN1 -. "POST /nodes/activate\n(bootstrap, HTTP, uso único)" .-> BE
    SN2 -. "POST /nodes/activate\n(bootstrap, HTTP, uso único)" .-> BE

    SN1 -- "OTLP gRPC (mTLS)" --> OTEL
    SN2 -- "OTLP gRPC (mTLS)" --> OTEL
    SA -- "OTLP gRPC (mTLS)" --> OTEL
    BE -- "OTLP gRPC (mTLS)" --> OTEL
```

---

## 2. Componentes

| Componente | Tecnologia | Porta(s) | Descrição |
|---|---|---|---|
| **Backend** | NestJS 11 (Node.js 25) | 3000 | API REST versionada (URI v1), orquestração de treinamento, emissão de certificados, integração Flower |
| **Frontend** | Next.js 16, React 19 | 3001 | Interface do usuário |
| **SuperLink** | Flower (fork `mentishub`) | 9091–9093 | Coordenador central da federação; gRPC para ServerApp, ClientApps e Backend |
| **ServerApp** | Python, Flower | — | Container Docker gerenciado pela plataforma via `dockerode`; executa estratégia FL |
| **ClientApp / SuperNode** | Python, Flower, PyTorch | — | Nó externo; executa treinamento local; conecta-se ao SuperLink via mTLS |
| **PostgreSQL (Supabase)** | supabase/postgres 17 | 5432 | Banco de dados principal; schema `platform` |
| **Supabase Auth** | GoTrue | 9999 | Autenticação de usuários (JWT) |
| **Supabase Storage** | storage-api | 5000 | Armazenamento de FABs (bucket `fab`) |
| **Kong** | Kong 3.x | 8000 / 8443 | Gateway da API Supabase |
| **OTel Collector** | otel-contrib | 4317 / 4318 | Recebe telemetria (mTLS no endpoint HTTP 4318); preserva atributos de recurso e exporta métricas para Prometheus |
| **Prometheus** | Prometheus 3.x | 9090 | Backend de métricas |
| **Grafana** | Grafana 12 | 3006 | Dashboards de observabilidade |

No Compose de desenvolvimento, `supabase-db` usa `init: true`: `docker-init`
é o PID 1 e recolhe processos órfãos, enquanto o PostgreSQL executa como filho.
Sem essa separação, um processo externo órfão encerrado com código 2 pode ser
adotado pelo postmaster e provocar recuperação por crash, interrompendo as
conexões SQL. A configuração mantém a mesma imagem e o mesmo volume do banco.

### Contrato de métricas de recursos

O agente instalado em cada nó é a fonte das medições do host e do container.
As métricas de CPU, memória, rede, disco e GPU (quando disponível) devem ser
exportadas por OTLP com os seguintes atributos de recurso:

| Atributo | Obrigatoriedade | Finalidade |
|---|---:|---|
| `run_id` | obrigatório durante o treinamento | Vincula a série à execução |
| `node_id` | obrigatório | Identifica o nó que realizou a medição |
| `client_id` | quando aplicável | Identifica o participante Flower |
| `experiment.condition` | recomendado | Identifica C0–C3 |
| `experiment.scenario` | recomendado | Identifica o cenário experimental |
| `experiment.repetition` | recomendado | Identifica a repetição do experimento |

O Collector converte esses atributos de recurso em labels Prometheus. Dessa
forma, o backend consulta as séries de recursos junto com as métricas do
treinamento usando `run_id`, sem criar um armazenamento paralelo ou perder a
correlação entre máquina, cliente e rodada. A ausência de GPU deve ser
representada por atributos explícitos do agente, e não por uma inferência da
plataforma.

A exportação OTLP do cliente e do agente ocorre a cada 5 segundos; o Collector
libera batches em até 1 segundo e o scrape do Prometheus ocorre a cada
5 segundos. O backend consulta a API com passo padrão de 15 segundos para a
interface; os artefatos experimentais consultam com passo de 5 segundos após
o encerramento (até 30 segundos de tolerância). O volume `prometheus_data`
persiste as amostras; cada execução arquiva sua resposta da API em arquivo
separado. O passo da consulta não cria precisão superior à cadência de scrape.

### Visualização e exportação das evidências

O monitoramento distingue os workers pelo `node_id` completo e identifica o
ServerApp separadamente. Recursos dos workers, recursos do ServerApp, qualidade
do modelo agregado e instrumentação não são apresentados como um único total.
Uma curva de accuracy agregada representa o modelo global; accuracy por worker
tem uma curva por participante. Legendas permanecem visíveis mesmo quando
curvas coincidem. Métricas ausentes aparecem como não coletadas, não como zero;
falhas de consulta aparecem como disponibilidade desconhecida.

Eventos Flower são consultados pela API autenticada existente
`GET /projects/:projectId/trainings/:trainingId/events`, em páginas de 200 eventos,
com limite de 100 páginas e rejeição de cursores inválidos ou não crescentes.
Eles mostram rodada, fases e participação, sem inventar loss ou accuracy.
C0/C2 não coletam esses eventos; C0/C1 não coletam as métricas FL App.
Consultas históricas e eventos atualizam a cada dez segundos enquanto a execução
está ativa. A lista e os estados das execuções também atualizam a cada dez segundos
com a página visível, incluindo treinos iniciados pelo executor externo.
A seleção de outra execução remonta o estado local do monitoramento.
O seletor identifica o experimento completo, incluindo lote, condição, cenário
e repetição; o cabeçalho preserva esse identificador e a seed nos prints.

SVG inclui título, unidades, legenda e fundo branco para inclusão em documentos.
CSV preserva os valores numéricos nas unidades originais e identifica os atores;
eventos têm exportação CSV própria com timestamps, fases, rodadas e IDs.
A consulta visual usa passo de 15 segundos e não substitui os arquivos brutos
experimentais de cinco segundos.

---

## 3. Fluxos Principais

### 3.1 Bootstrap de Nó

```mermaid
sequenceDiagram
    participant No as Nó (SuperNode)
    participant BE as Backend
    participant SL as SuperLink

    No->>No: gera par ECDSA P-384
    No->>BE: POST /nodes/activate<br/>{ psk, ecPublicKey }
    BE->>BE: valida PSK (SHA-256 hash)
    BE->>BE: registra ecPublicKey, seta activatedAt
    BE->>BE: emite cert X.509 (7d, CN=nodeId)
    BE->>SL: registra nó na federação (gRPC)
    BE-->>No: { clientCert, rootCa }
    No->>SL: conecta via mTLS<br/>(sem mais contato com Backend)
```

### 3.2 Ciclo de Treinamento

```mermaid
sequenceDiagram
    participant U as Usuário
    participant BE as Backend
    participant DS as Supabase Storage
    participant DK as Docker
    participant SA as ServerApp
    participant SL as SuperLink
    participant SN as SuperNodes

    U->>BE: POST /trainings (PENDING)
    U->>BE: POST /trainings/{id}/deploy
    BE->>DK: inicia container ServerApp<br/>(NODE_PSK injetado)
    DK-->>SA: container iniciado
    SA->>BE: POST /nodes/activate (bootstrap interno)
    BE-->>SA: { clientCert, rootCa }
    BE-->>U: status → READY

    U->>BE: POST /trainings/{id}/run
    BE->>DS: baixa FAB
    DS-->>BE: conteúdo .fab
    BE->>SL: startRun (gRPC + FAB)
    BE->>SN: status → TRAINING

    loop Rodadas de Treinamento
        SL->>SA: coordena estratégia
        SL->>SN: distribui tarefas
        SN-->>SL: resultados locais
        SA-->>SL: agrega modelo
        SL-->>BE: StreamEvents (round/node events)
        BE->>BE: atualiza Round, Node no DB
    end

    SL-->>BE: StreamRunEvents encerrado
    BE->>SL: ListRuns(runId) — confere status e subStatus
    alt finished/completed
        BE->>BE: status → COMPLETED
    else finished/failed ou finished/stopped
        BE->>BE: status → FAILED
    else status indisponível ou não terminal
        BE->>BE: preserva RUNNING e tenta novamente
    end
```

Ao confirmar um estado terminal, o backend atualiza o run e libera, na mesma
transação, os nós participantes ainda em `TRAINING`; nós desconectados
(`OFFLINE`) não são marcados como prontos. O fim do stream, isoladamente, não
prova conclusão bem-sucedida: o backend consulta `ListRuns` e só conclui se
Flower informar `finished/completed`. Falha ou interrupção terminada vira
`FAILED`; indisponibilidade da consulta mantém o run ativo para nova leitura.
O observador mantém seu registro e cursor enquanto consulta os runs ativos para
reabrir o stream. Se essa consulta falhar durante indisponibilidade do PostgreSQL,
agenda nova tentativa em 5 s sem remover a supervisão nem encerrar o processo.
Uma consulta bem-sucedida que não encontre mais o run ativo encerra o observador.

Para as condições experimentais C0/C2, o backend inicia o ServerApp com
`FL_APP_NATIVE_IMAGE` (ID Docker completo), além de SuperNodes nativos;
C1/C3 usam `FL_APP_IMAGE` instrumentada. A seleção é feita exclusivamente
entre imagens configuradas no backend, nunca por uma referência fornecida
diretamente no request. O manifest do experimento captura os IDs efetivos e
o lançamento confere o container implantado antes de iniciar o Flower.
O label `mentishub.runtime-dependency-installation` da imagem inspecionada
controla o opt-in do SuperExec: `false` omite
`--allow-runtime-dependency-installation`, enquanto `true` e label ausente
mantêm a instalação de FABs genéricos. Valor inválido ou falha de inspeção
bloqueia a implantação. A política pertence à imagem, não à condição C0–C3
nem a um argumento de imagem recebido no request.

O estudo selado exige dependências completas preinstaladas, com Torch 2.11,
torchvision 0.26 e backend CPU ou cu128/CUDA 12.8 congelados. Seu manifesto
rejeita instalação habilitada e evidência incompleta, e o launcher reconfere
imagem e comando do ServerApp antes de `/run`. A preparação ocorre fora do
treinamento medido e não autoriza fallback, tolerância maior ou retry.

No modo genérico, o volume `mentishub-uv-cache`, montado em `/app/.cache/uv`,
é também `UV_CACHE_DIR`; pertence a `app` (UID 49999). O cache conserva pacotes,
mas não prova prontidão nem impede resolução/download numa execução nova.
Ambientes por FAB permanecem isolados em `mentishub-flwr-serverapp`.

### 3.3 Renovação de Certificado

```mermaid
sequenceDiagram
    participant No as Nó
    participant BE as Backend

    No->>No: gera challenge (timestamp:nonce)
    No->>No: assina challenge com chave ECDSA P-384<br/>(formato OpenSSH)
    No->>BE: POST /nodes/rotate<br/>{ nodeId, challenge, signature }
    BE->>BE: verifica assinatura ECDSA P-384
    BE->>BE: emite novo cert X.509 (7d)
    BE-->>No: { clientCert, rootCa }
```

---

## 4. Segurança e Autenticação

| Caminho | Mecanismo |
|---|---|
| Usuário → Backend | Supabase JWT; validado pelo `APP_GUARD` global |
| Nó → Backend (bootstrap) | PSK `{base32NodeId}.{base64urlSecret}` — uso único |
| Nó → Backend (renovação) | Challenge-response ECDSA P-384 (OpenSSH signature) |
| Nó / ServerApp → SuperLink | mTLS com cert X.509 emitido pela Root CA da plataforma |
| Backend → SuperLink | gRPC com cert de serviço da plataforma |
| Nó → OTel Collector HTTP | mTLS obrigatório (porta 4318); gRPC 4317 permanece interno, sem TLS no YAML atual |

**PKI:** Root CA única para toda a plataforma (`@peculiar/x509`). Certs de nós: TTL 7 dias, `CN={nodeId}`, SAN `spiffe://mentishub/node/{nodeId}`. Sem CAs intermediárias por organização.

### Coordenador experimental no laboratório

A topologia aprovada coloca backend, SuperLink, banco, auth/rest/storage/Kong,
OTel e Prometheus no mesmo host `lab-p0`, com scheduler e supervisores locais.
O corte depende da política efetiva de firewall e da restauração coerente de
PostgreSQL, storage e SQLite, preservando os três IDs Flower existentes.
Não se executa seed ou inicialização de uma nova PKI nessa migração.

O override `docker-compose.lab.yml` mantém Runtime/Exec 9091, Control 9093,
backend, banco e serviços administrativos sem publicação LAN. Somente Fleet
9092, HTTPS de credenciais 8443 e OTLP HTTP 4318 são publicados no endereço
verificado e devem ter ingresso limitado às origens dos workers, inclusive no
encaminhamento Docker. A raiz e a chave de serviço existentes são preservadas;
o certificado inclui a LAN, e a terminação HTTPS usa chave serverAuth distinta.
SuperLink, OTel e Kong não montam a chave da CA; emissão continua no backend.
O snapshot confirmou encaminhamento Docker antes do UFW e `DOCKER-USER`
vazio. O instalador de ingresso do agregador prepara uma tabela nftables
própria antes do DNAT, limitada ao IP/interface LAN de p0, às três portas e
aos dois IPs Windows verificados. A configuração e a unit persistentes são
root-owned; tabelas Docker/UFW/Tailscale não são alteradas. A instalação por sudo
confirmou a preservação das demais políticas; tráfego TCP dos dois Windows
passou nas três portas, e a origem Docker não autorizada foi bloqueada.
TLS dos três workers e calibrações nativa/falha controlada passaram no destino;
as provas protegidas ficam em `fl-app/experiments/runs/lab-v14-preparation`.

Kong aceita no listener HTTPS somente POST nos caminhos de ativação e rotação.
Além das rotas, um guard global confere esquema, método e caminho antes do
upstream: `protocols: [http]` isoladamente não exclui HTTPS no Kong observado.
Auth/rest/storage continuam acessíveis somente por HTTP interno. A API
administrativa Kong fica desativada. Os nós verificam CA e hostname antes de
transmitir PSK/assinatura, sem `curl -k` ou downgrade.

O PC recebe cópia independente de evidências fechadas. Perda dessa conexão não
altera treinamento, validade ou armazenamento primário do laboratório.

---

## 5. Rede

Todos os serviços operam na rede Docker `mentishub-network`. Comunicação entre serviços usa hostnames de serviço — nunca `localhost`. Portas expostas ao host somente para desenvolvimento.

### Perfil local para visualização de dados importados

`docker-compose.local.yml` complementa o Compose de desenvolvimento com portas
publicadas apenas em `127.0.0.1` e uma rede local própria. `scripts/local-dev.mjs`
gera segredos e certificados locais, copia o volume PostgreSQL para
`mentishub-local-postgres` e copia o TSDB Prometheus para
`mentishub-local-prometheus`. A cópia do Prometheus é feita com o container
original parado e ele é reiniciado após a cópia. O volume `tcc_import_storage`
contém 8 objetos, mas não é montado nem copiado neste perfil; por escolha de
execução, Storage usa o volume local novo e vazio `mentishub-local-storage`.
O inicializador recusa volumes de destino já existentes sem estado de controle;
`down` não remove volumes.

As senhas de papéis de serviço e o segredo JWT são rotacionados somente na cópia
local do PostgreSQL. Os hashes das senhas de usuários são mantidos; tokens
emitidos anteriormente não são aceitos pela cópia. Cadastro e o serviço
`supabase-storage-init` ficam desativados por padrão; FABs e outros objetos
Storage não ficam disponíveis na aplicação local. O frontend usa Webpack no
modo local para compilar as fontes Google do Next.js. O backend constrói os
pacotes base e usa os artefatos TypeScript de protobuf presentes na cópia de
fontes, sem depender do ambiente virtual Flower ausente do pacote. Também não
recebe o socket Docker, portanto orquestração/treinamento não está disponível.
Nenhuma rotina de seed ou treinamento é executada.

O perfil foi preparado para macOS/Apple Silicon usando emulação `linux/amd64`
para o PostgreSQL restaurado; o ambiente de origem validado é Linux/amd64.
Essa emulação pode reduzir o desempenho. As URLs são locais: plataforma
`http://localhost:3001`, Prometheus `http://localhost:9091`, Grafana
`http://localhost:3006` e Studio `http://localhost:3005`.

---
