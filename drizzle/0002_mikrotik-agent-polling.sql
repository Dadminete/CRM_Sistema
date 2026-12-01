CREATE TABLE "mikrotik_agent_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"router_id" varchar(30) NOT NULL,
	"action" varchar(30) NOT NULL,
	"payload" jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"claimed_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "mikrotik_router_snapshots" (
	"router_id" varchar(30) PRIMARY KEY NOT NULL,
	"payload" jsonb NOT NULL,
	"reported_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX "mikrotik_agent_jobs_router_status_created_idx" ON "mikrotik_agent_jobs" USING btree ("router_id","status","created_at");--> statement-breakpoint