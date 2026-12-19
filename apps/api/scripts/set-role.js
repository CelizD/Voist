// Uso: node scripts/set-role.js <correo|usuario> <USER|MODERATOR|ADMIN|SUPERADMIN>
// Da (o quita) un rol del equipo. Hace falta DATABASE_URL.
const { PrismaClient } = require('@prisma/client');

const ROLES = ['USER', 'MODERATOR', 'ADMIN', 'SUPERADMIN'];

async function main() {
  const [who, role] = process.argv.slice(2);
  if (!who || !ROLES.includes(role)) {
    console.error(`Uso: node scripts/set-role.js <correo|usuario> <${ROLES.join('|')}>`);
    process.exit(1);
  }
  const db = new PrismaClient();
  try {
    const id = who.toLowerCase();
    const user = await db.user.findFirst({ where: { OR: [{ email: id }, { username: id }], deletedAt: null } });
    if (!user) throw new Error(`No existe la cuenta ${who}`);
    await db.user.update({ where: { id: user.id }, data: { role } });
    // El rol viaja en el token de acceso: los tokens actuales caducan solos en pocos minutos.
    console.log(`@${user.username} ahora es ${role}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
