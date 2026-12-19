/* eslint-disable no-console */
/**
 * مخرج طوارئ المالك، مبني في الصورة (dist/owner-reset-runner.js):
 *   node dist/owner-reset-runner.js [بريد المالك أو رقمه]
 * يصدر رمز إعادة تعيين لحساب المالك. إن أُرسل بالبريد أو برسالة آلية لا يُطبع شيء سرّي؛
 * وإلا يُطبع الرمز وحده على stdout (والشرح على stderr). انظر apps/api/DATABASE.md.
 */
import { ConfigService } from '@nestjs/config';

import configuration from './config/configuration';
import { PrismaService } from './common/prisma/prisma.service';
import { CryptoService } from './common/crypto/crypto.service';
import { CodesService } from './modules/auth/codes.service';
import { StaffNotificationsService } from './modules/staff-notifications/staff-notifications.service';
import { emailSenderFrom, smsSenderFrom } from './modules/auth/senders/senders.providers';
import { issueOwnerResetCode } from './bootstrap/owner-reset';

async function main() {
  const config = new ConfigService(configuration());
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const crypto = new CryptoService(config);
    const codes = new CodesService(prisma, crypto, config, smsSenderFrom(config), emailSenderFrom(config), new StaffNotificationsService(prisma));
    const res = await issueOwnerResetCode(prisma, codes, crypto, process.argv[2]);
    if (res.channel === 'shell') {
      console.error(`رمز إعادة التعيين لـ ${res.identifier} (صالح لدقائق، مرة واحدة):`);
      console.log(res.code);
    } else {
      console.error(`أُرسل رمز إعادة التعيين إلى ${res.to}.`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
