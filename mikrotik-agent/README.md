# Conector MikroTik sin VPS

Este modo permite que RouterOS inicie conexiones HTTPS hacia el CRM. No requiere abrir puertos API en el router ni ejecutar un servidor fuera de Vercel. El CRM guarda acciones limitadas en una cola; el router las recoge en la siguiente sincronización.

## Antes de activarlo

- El router que ejecuta el script necesita salida a Internet y DNS funcional.
- Usa RouterOS 7. El certificado HTTPS del CRM debe validarse desde RouterOS; no desactives la comprobación TLS.
- El script inicia con `allowActions=false`: sincroniza lecturas, pero no recoge ni ejecuta trabajos pendientes. No lo cambies a `true` hasta completar la prueba de lectura y revisar la configuración de cortes.
- RouterOS limita `http-data` de Fetch a 64 KB. El script solicita solo los campos que consume el CRM para reducir el reporte; si aun así supera 60 KB, envía solo identidad y recursos. En ese caso no se sincroniza el inventario.
- `.id` no se puede incluir en `proplist`; el script conserva los identificadores de Simple Queues y address lists al construir esas filas con `find` y `get`.
- La migración `0002` ya está aplicada en la base de datos configurada para este proyecto. Si preparas otro entorno, verifica que `DATABASE_URL` apunte a su base correcta y ejecuta `npx drizzle-kit migrate`.
- No ejecutes manualmente las migraciones `0000` o `0001`, ni uses `drizzle-kit push`. Si `drizzle-kit migrate` indica que esas migraciones anteriores siguen pendientes, detente y revisa que estés conectado a la base correcta.
- Esta integración no debe compartir los mismos routers con el gateway Node.js legado.
- Primero instala y prueba solo en un router. No cambies servicios API ni WireGuard para esta arquitectura.

## Preparar el CRM

1. Genera un token distinto para cada router. En una terminal con Node.js:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

2. En **Vercel → proyecto → Settings → Environment Variables**, añade:
   - `MIKROTIK_AGENT_VPH_TOKEN` para VPH.
   - `MIKROTIK_AGENT_DHCP_TOKEN` para DHCP.
   - `MIKROTIK_AGENT_BALANCEADOR_TOKEN` para Balanceador.

   Pega el token correspondiente en cada variable. No lo compartas por chat, no lo publiques ni lo agregues al repositorio. Reemplaza el token de ejemplo, no lo uses literalmente.

3. Vuelve a desplegar la aplicación. La pantalla de estado mostrará los routers desconectados hasta que cada uno envíe su primer reporte.

## Instalar en el RB760iGS

1. Descarga un backup desde **Winbox → Files → Backup** y guarda una copia fuera del router.
2. Asegúrate de que el reloj y DNS del router funcionan y que RouterOS confía en el certificado HTTPS de tu dominio de Vercel.
3. Confirma en **IP → Firewall → Filter Rules** cuál regla existente aplica los bloqueos de la lista `Cortes`. El script solo ejecutará cortes si existe una regla con el comentario exacto `CRM - bloqueo Cortes`. No crees una regla nueva sin revisar las reglas y entradas actuales: podría interrumpir a abonados que ya están en `Cortes`.
4. Abre `routeros-agent-script.rsc`, cambia:
   - `crmUrl` por el dominio real del CRM, sin `/` al final.
   - `routerId` por `vph`, `dhcp` o `balanceador`. El RB760iGS que indicaste en `172.15.0.1` corresponde a `vph`, que cubre `172.15.0.0/21`; vuelve a comprobarlo si cambió su IP.
   - `agentToken` por el token VPH que guardaste en Vercel.
5. En Winbox abre **System → Scripts**, crea un script, por ejemplo `crm-agent-vph`, y pega el contenido del archivo como **Source**. Concede solo los permisos necesarios para leer estado, modificar Simple Queues/lista de corte y ejecutar Fetch. No otorgues permisos de reboot, policy o sensitive si no son necesarios para tu versión/configuración.
6. Ejecuta el script manualmente y revisa **Log**. Si aparece `snapshot exceeds 60 KB`, el reporte fue resumido y no contiene inventario.
7. En el CRM abre `/dashboard/mikrotik/dashboard` y confirma que muestra el router conectado. Comprueba también que `/api/mikrotik/clients?routerId=vph` devuelve clientes antes de crear un Scheduler.
8. Solo después de validar el inventario, crea en **System → Scheduler** una tarea con `Interval: 30s` y `On Event: crm-agent-vph`. Mantén `allowActions=false` durante esta sincronización de lectura; no se ejecutarán cambios de velocidad, cortes ni reactivaciones.

El endpoint utilizado es `POST /api/mikrotik/agent/sync`. Cada router se autentica con su propio token Bearer. El reporte incluye los campos necesarios de DHCP leases, Simple Queues, ARP, address lists, interfaces y recursos; si supera el límite de Fetch, envía solo identidad y recursos.

Si el router rechaza la sincronización, revisa **Log** en Winbox: el script muestra el código de validación (`invalid_json`, `invalid_snapshot`, entre otros) solo después de autenticar el token. El endpoint no registra el cuerpo ni la clave. Un `401` indica un rechazo de autenticación; revisa la configuración de Production y el router sin compartir la clave.

## Límites operativos

- El router ejecuta como máximo 10 trabajos por reporte. Las acciones aparecen como **en cola** hasta que el router las aplica y confirma en su siguiente reporte.
- Los reportes que lleven más de 3 minutos se consideran desconectados.
- El script no crea la regla de firewall de cortes; requiere que ya exista y que haya sido revisada.
- La sincronización periódica con Vercel depende de que el router tenga salida HTTPS/DNS y de que los certificados se validen correctamente.
