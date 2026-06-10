require('dotenv').config();
const bcrypt = require('bcryptjs');
const { getDb, saveDb, queryOne } = require('./db');

async function seed() {
  const db = await getDb();

  const existing = queryOne(db, 'SELECT COUNT(*) as count FROM agents');
  const count = existing?.count || 0;

  if (count > 0) {
    console.log(`Agents already exist (${count}), skipping seed.`);
    return;
  }

  const agents = [
    { name: 'Efraín Cárdenas', email: process.env.ADMIN_EMAIL || 'efrain@expertotelcel.com', password: process.env.ADMIN_PASSWORD || 'admin123', is_admin: 1 },
    { name: 'Juan Cruz Mosca', email: 'juan@expertotelcel.com', password: 'juan123', is_admin: 1 },
  ];

  for (const agent of agents) {
    const hash = await bcrypt.hash(agent.password, 10);
    db.run(
      'INSERT INTO agents (name, email, password_hash, is_admin) VALUES (?, ?, ?, ?)',
      [agent.name, agent.email, hash, agent.is_admin]
    );
    console.log(`Agent created: ${agent.name} (${agent.email})`);
  }

  saveDb();
  console.log('Seed complete.');
  if (require.main === module) process.exit(0);
}

if (require.main === module) {
  seed().catch(err => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}

module.exports = seed;
