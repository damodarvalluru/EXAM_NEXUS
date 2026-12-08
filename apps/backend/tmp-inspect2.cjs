const fs = require('fs');
const path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
}
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  const users = await prisma.user.findMany({
    where: { tenantId: { not: null } },
    select: {
      id: true, email: true, tenantId: true, status: true,
      memberships: { select: { tenantId: true, status: true } },
      assignedRoles: { select: { tenantId: true, role: { select: { name: true } } } },
    },
  });
  console.log('TENANT USERS');
  for (const u of users) {
    console.log(u.email, '| tenant', u.tenantId, '| status', u.status, '| memberships', JSON.stringify(u.memberships), '| roles', JSON.stringify(u.assignedRoles));
  }
  const results = await prisma.result.groupBy({ by: ['tenantId', 'examinationId', 'status'], _count: { _all: true } });
  console.log('RESULTS', JSON.stringify(results, null, 2));
  const links = await prisma.examinationAccessLink.findMany({ take: 5 });
  console.log('EXAM ACCESS LINKS', links);
  const orgConfigs = await prisma.organisation.findMany({
    where: { status: 'APPROVED' },
    select: { id: true, name: true, studentLoginConfig: true, resultDisplayConfig: true },
  });
  console.log('APPROVED CONFIGS', JSON.stringify(orgConfigs, null, 2));
  await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
