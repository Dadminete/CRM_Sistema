ALTER TABLE "suscripciones" ADD COLUMN "mikrotik_router_id" varchar(30);
--> statement-breakpoint
ALTER TABLE "suscripciones" ADD COLUMN "tipo_conexion" varchar(20);
--> statement-breakpoint
ALTER TABLE "suscripciones" ADD COLUMN "mikrotik_identificador" varchar(150);
--> statement-breakpoint
ALTER TABLE "suscripciones" ADD COLUMN "mikrotik_queue" varchar(150);
--> statement-breakpoint
ALTER TABLE "suscripciones" ADD COLUMN "mikrotik_estado" varchar(30);
--> statement-breakpoint
ALTER TABLE "suscripciones" ADD COLUMN "mikrotik_ultima_sincronizacion" timestamp(6) with time zone;
--> statement-breakpoint
ALTER TABLE "suscripciones" ADD COLUMN "motivo_corte" text;
--> statement-breakpoint
ALTER TABLE "suscripciones" ADD COLUMN "velocidad_temporal" jsonb;
--> statement-breakpoint
ALTER TABLE "equipos_cliente" ADD COLUMN "mikrotik_router_id" varchar(30);
--> statement-breakpoint
ALTER TABLE "equipos_cliente" ADD COLUMN "dhcp_server" varchar(100);
--> statement-breakpoint
ALTER TABLE "equipos_cliente" ADD COLUMN "ultima_ip_detectada" inet;
--> statement-breakpoint
ALTER TABLE "equipos_cliente" ADD COLUMN "ultima_conexion" timestamp(6) with time zone;
