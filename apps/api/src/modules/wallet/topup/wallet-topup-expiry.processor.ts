import { OnModuleInit } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { WalletTopupService } from './wallet-topup.service';

/** طابور خاص (كـ usdt): معالج ثانٍ على maintenance كان سيأخذ مهام ليست له. */
export const TOPUP_QUEUE = 'wallet-topups';
export const EXPIRE_TOPUPS_JOB = 'expire-wallet-topups';

/** ينهي طلبات الشحن التي لم يُحوَّل لها شيء بعد المهلة، كل ربع ساعة. آمن عند التكرار. */
@Processor(TOPUP_QUEUE, { concurrency: 1 })
export class WalletTopupExpiryProcessor extends WorkerHost implements OnModuleInit {
  constructor(private readonly topups: WalletTopupService, @InjectQueue(TOPUP_QUEUE) private readonly queue: Queue) {
    super();
  }

  /** المهام المتكررة لها مفتاح، فتسجيلها عند كل إقلاع لا يكررها. لا تُسجَّل في الاختبارات. */
  async onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    await this.queue.add(EXPIRE_TOPUPS_JOB, {}, {
      repeat: { pattern: '*/15 * * * *' },
      jobId: `cron-${EXPIRE_TOPUPS_JOB}`,
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 200 },
    });
  }

  async process(job: Job) {
    if (job.name !== EXPIRE_TOPUPS_JOB) throw new Error(`Unknown wallet top-up job "${job.name}"`);
    return { expired: await this.topups.expireStale() };
  }
}
