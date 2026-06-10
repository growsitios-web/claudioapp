# Manual de Despliegue en Producción (CLAUDIO)

Este documento está diseñado para que cualquier desarrollador (o asistente de IA como Claude/Antigravity) pueda desplegar el chatbot CLAUDIO en un servidor de producción (Hostinger, VPS, etc.).

## 1. Requerimientos del Servidor
- **Node.js:** Versión 18 o superior.
- **Base de Datos:** Ninguna externa requerida (Usa `sql.js` / SQLite incrustado).
- **Dominio y SSL:** Certificado SSL obligatorio (HTTPS) para habilitar conexiones seguras WebSockets (`wss://`).

## 2. Archivos a Subir al Servidor
Debes subir **todos los archivos** del proyecto, **EXCEPTO**:
- La carpeta `node_modules/`
- Archivos terminados en `.db` dentro de `data/` (A menos que quieras migrar historial previo).
- Archivos `.zip` o `.log`.

> [!TIP]
> **Comando de Compresión Listo para Producción (Mac/Linux):**
> `zip -r claudioapp_deploy.zip . -x "node_modules/*" -x "data/*.db" -x ".git/*" -x "scratch/*"`

## 3. Pasos de Instalación
1. Descomprime los archivos en tu carpeta destino del servidor (Ej: `/home/usuario/public_html/claudio` o equivalente).
2. Abre la terminal en esa carpeta y ejecuta la instalación de dependencias:
   ```bash
   npm install
   ```
3. Edita o crea el archivo `.env` en la raíz (ver "Variables de Entorno").
4. Inicia la aplicación.

## 4. Variables de Entorno (.env)
Asegúrate de configurar estas variables en producción:
```env
PORT=3000
JWT_SECRET=CAMBIAR_POR_UNA_CLAVE_SEGURA_ALEATORIA_LARGA
JWT_EXPIRES_IN=24h
ADMIN_EMAIL=efrain@expertotelcel.com
ADMIN_PASSWORD=ContraseñaSegura123
NODE_ENV=production
# Aquí puedes agregar luego Webhooks (Slack/Discord/Zoho)
# ZOHO_WEBHOOK_URL=https://flow.zoho.com/...
```

> [!WARNING]
> **`JWT_SECRET` es obligatoria.** Sin ella el servidor arranca pero **toda** creación de chat y login de administrador falla (la petición se queda colgada sin respuesta). Usa una cadena aleatoria larga y distinta de la de desarrollo.

## 5. Arranque en Modo Producción (CRÍTICO)
> [!WARNING]
> **Importante para WebSockets y SQLite:** 
> Nunca inicies la aplicación en "Cluster Mode" (múltiples instancias). Si usas PM2 en un VPS, debes forzar el **Fork Mode** (1 sola instancia) para evitar conflictos de escritura en la base de datos local y pérdida de sesiones WebSocket.

### Opción A — Hostinger (App Manager / Node.js compartido)
En hPanel → **Avanzado → Node.js**, configura:
- **Versión de Node.js:** 18 o superior.
- **Carpeta de la aplicación:** la carpeta donde subiste los archivos.
- **Archivo de inicio de la aplicación (startup file):** `app.js`.

> [!IMPORTANT]
> El campo *startup file* de Hostinger trae `app.js` por defecto. Este proyecto incluye un `app.js` en la raíz que carga el servidor real (`server/index.js`), por lo que **debes dejar `app.js`** (o escribir `server/index.js` explícitamente). Si el campo apunta a un archivo que no existe, Passenger no arranca la app y el deploy "falla".

Después de configurarlo, usa el botón **Run NPM Install** y luego **Restart** del panel.

### Opción B — VPS con PM2
```bash
pm2 start server/index.js --name "claudio-app" --instances 1
pm2 save
```

## 6. Integración del Widget en el Sitio Web
Para agregar el bot flotante a `expertotelcel.com` (WordPress u otro), solo debes insertar este script antes de cerrar la etiqueta `</body>`:

```html
<script src="https://tudominio.com/js/widget.js"></script>
```
*(Asegúrate de cambiar `tudominio.com` por la ruta real donde instalaste el backend).*
