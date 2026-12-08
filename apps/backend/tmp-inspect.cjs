const fs = require('fs');
const path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
}
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  const orgs = await prisma.organisation.findMany({
    select: { id: true, name: true, slug: true, status: true, deletedAt: true },
    take: 20,
  });
  console.log('ORG COUNT', await prisma.organisation.count());
  console.log('ORGS', JSON.stringify(orgs, null, 2));
  const users = await prisma.user.findMany({
    select: { id: true, email: true, tenantId: true, status: true, globalRole: true },
    take: 30,
  });
  console.log('USER COUNT', await prisma.user.count());
  console.log('USERS', JSON.stringify(users, null, 2));
  const exams = await prisma.examination.findMany({
    select: { id: true, title: true, tenantId: true, status: true, startsAt: true, endsAt: true, publishedAt: true },
    take: 20,
  });
  console.log('EXAM COUNT', await prisma.examination.count());
  console.log('EXAMS', JSON.stringify(exams, null, 2));
  const links = await prisma.resultLink.findMany({ take: 5 });
  console.log('RESULT LINKS', links.length, JSON.stringify(links.map(l => ({id:l.id, token:l.token, status:l.status, tenantId:l.tenantId})), null, 2));
  await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
