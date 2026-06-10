require('dotenv').config();
const { getDb, saveDb, closeDb, queryAll } = require('./db');

async function cleanup() {
  console.log('Iniciando limpieza de chats vacíos en la base de datos...');
  const db = await getDb();

  // Buscar todos los chats vacíos (sin nombre, sin correo y sin mensajes del usuario)
  const query = `
    SELECT id, created_at FROM chats 
    WHERE 
      (user_name IS NULL OR trim(user_name) = '') AND
      (user_email IS NULL OR trim(user_email) = '') AND
      NOT EXISTS (SELECT 1 FROM messages WHERE chat_id = chats.id AND role = 'user')
  `;

  const emptyChats = queryAll(db, query);
  const total = emptyChats.length;

  if (total === 0) {
    console.log('No se encontraron chats vacíos para limpiar.');
    closeDb();
    return;
  }

  console.log(`Se encontraron ${total} chats vacíos. Procediendo con la eliminación...`);

  // Deshabilitar temporalmente las claves foráneas para eliminar de forma segura
  db.run('PRAGMA foreign_keys=OFF');

  let deletedMessages = 0;
  let deletedTags = 0;
  let deletedLeads = 0;
  let deletedProfiles = 0;
  let deletedChats = 0;

  for (const chat of emptyChats) {
    // 1. Eliminar mensajes asociados
    const mRes = db.run('DELETE FROM messages WHERE chat_id = ?', [chat.id]);
    deletedMessages += db.getRowsModified();

    // 2. Eliminar etiquetas asociadas
    db.run('DELETE FROM chat_tags WHERE chat_id = ?', [chat.id]);
    deletedTags += db.getRowsModified();

    // 3. Eliminar leads asociados (si existiesen)
    db.run('DELETE FROM leads WHERE chat_id = ?', [chat.id]);
    deletedLeads += db.getRowsModified();

    // 4. Eliminar perfiles asociados
    db.run('DELETE FROM user_profiles WHERE chat_id = ?', [chat.id]);
    deletedProfiles += db.getRowsModified();

    // 5. Eliminar el chat
    db.run('DELETE FROM chats WHERE id = ?', [chat.id]);
    deletedChats += db.getRowsModified();
  }

  // Volver a habilitar las claves foráneas
  db.run('PRAGMA foreign_keys=ON');

  console.log('Guardando cambios en la base de datos...');
  saveDb();
  closeDb();

  console.log('\n--- Resumen de Limpieza ---');
  console.log(`Chats eliminados:     ${deletedChats}`);
  console.log(`Mensajes eliminados:  ${deletedMessages}`);
  console.log(`Etiquetas eliminadas: ${deletedTags}`);
  console.log(`Leads eliminados:     ${deletedLeads}`);
  console.log(`Perfiles eliminados:  ${deletedProfiles}`);
  console.log('---------------------------');
  console.log('¡Limpieza completada con éxito!');
}

cleanup().catch(err => {
  console.error('Error al ejecutar la limpieza:', err);
  process.exit(1);
});
