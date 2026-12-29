CREATE TABLE "platform"."training_events" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "task_event_id" BIGINT NOT NULL,
    "event_id" UUID NOT NULL,
    "type" VARCHAR(80) NOT NULL,
    "phase" VARCHAR(16) NOT NULL,
    "node_id" VARCHAR(100),
    "server_round" INTEGER,
    "timestamp" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "training_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "training_events_run_id_task_event_id_key"
    ON "platform"."training_events"("run_id", "task_event_id");
CREATE UNIQUE INDEX "training_events_run_id_event_id_key"
    ON "platform"."training_events"("run_id", "event_id");
CREATE INDEX "training_events_run_id_node_id_server_round_task_event_id_idx"
    ON "platform"."training_events"("run_id", "node_id", "server_round", "task_event_id");

ALTER TABLE "platform"."training_events" ADD CONSTRAINT "training_events_run_id_fkey"
    FOREIGN KEY ("run_id") REFERENCES "platform"."training_runs"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
