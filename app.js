// Punto de arranque para Hostinger (CloudLinux NodeJS Selector / Passenger).
// El panel de Hostinger usa "app.js" como startup file por defecto.
// El servidor real vive en server/index.js.
require('./server/index.js');
