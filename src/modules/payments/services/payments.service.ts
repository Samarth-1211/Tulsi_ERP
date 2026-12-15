import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { NotificationType, PaymentDueStatus, Prisma, Role, UserStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { CreatePaymentDueDto, PaymentDueQueryDto, UpdatePaymentDueDto } from '../dto/payment-due.dto';

/** A payment counts as overdue once it is this many days past its order date. */
export const PAYMENT_DUE_OVERDUE_DAYS = 21;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private reminderRunning = false;

  constructor(private readonly prisma: PrismaService) {}

  private daysSinceOrder(orderDate: Date): number {
    return Math.floor((Date.now() - new Date(orderDate).getTime()) / DAY_MS);
  }

  private decorate<T extends { orderDate: Date; status: PaymentDueStatus }>(row: T) {
    const daysSinceOrder = this.daysSinceOrder(row.orderDate);
    return { ...row, daysSinceOrder, isOverdue: row.status === PaymentDueStatus.PENDING && daysSinceOrder >= PAYMENT_DUE_OVERDUE_DAYS };
  }

  // ---------- read ----------

  async list(actor: AuthenticatedUser, q: PaymentDueQueryDto) {
    const where: Prisma.PaymentDueWhereInput = { orgId: actor.orgId, deletedAt: null };

    const status = q.status ?? 'PENDING';
    if (status === 'PENDING') where.status = PaymentDueStatus.PENDING;
    else if (status === 'PAID') where.status = PaymentDueStatus.PAID;

    if (q.overdueOnly === 'true') {
      where.status = PaymentDueStatus.PENDING;
      where.orderDate = { lte: new Date(Date.now() - PAYMENT_DUE_OVERDUE_DAYS * DAY_MS) };
    }

    if (q.search) {
      where.OR = ['customerName', 'customerPhone', 'productName'].map(
        (f) => ({ [f]: { contains: q.search, mode: 'insensitive' } }) as Prisma.PaymentDueWhereInput,
      );
    }

    const page = q.page ?? 1;
    const pageSize = Math.min(q.pageSize ?? 25, 200);
    // Oldest order first — the most overdue bubbles to the top.
    const [rows, total] = await Promise.all([
      this.prisma.paymentDue.findMany({ where, orderBy: { orderDate: 'asc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.paymentDue.count({ where }),
    ]);
    return { items: rows.map((r) => this.decorate(r)), total, page, pageSize };
  }

  async summary(actor: AuthenticatedUser) {
    const cutoff = new Date(Date.now() - PAYMENT_DUE_OVERDUE_DAYS * DAY_MS);
    const [pending, paidCount] = await Promise.all([
      this.prisma.paymentDue.findMany({
        where: { orgId: actor.orgId, deletedAt: null, status: PaymentDueStatus.PENDING },
        select: { numberOfSheets: true, orderDate: true },
      }),
      this.prisma.paymentDue.count({ where: { orgId: actor.orgId, deletedAt: null, status: PaymentDueStatus.PAID } }),
    ]);

    let pendingSheets = 0;
    let overdueCount = 0;
    let overdueSheets = 0;
    for (const p of pending) {
      pendingSheets += p.numberOfSheets;
      if (p.orderDate <= cutoff) {
        overdueCount++;
        overdueSheets += p.numberOfSheets;
      }
    }
    return { pendingCount: pending.length, pendingSheets, overdueCount, overdueSheets, paidCount, overdueDays: PAYMENT_DUE_OVERDUE_DAYS };
  }

  async get(actor: AuthenticatedUser, id: string) {
    const due = await this.prisma.paymentDue.findFirst({ where: { id, orgId: actor.orgId, deletedAt: null } });
    if (!due) throw new NotFoundException('Payment due not found');
    return this.decorate(due);
  }

  // ---------- write ----------

  async create(actor: AuthenticatedUser, dto: CreatePaymentDueDto) {
    const due = await this.prisma.paymentDue.create({
      data: {
        orgId: actor.orgId,
        createdById: actor.userId,
        customerName: dto.customerName.trim(),
        customerPhone: dto.customerPhone?.trim() || null,
        productName: dto.productName.trim(),
        numberOfSheets: dto.numberOfSheets,
        orderDate: new Date(dto.orderDate),
        note: dto.note?.trim() || null,
      },
    });
    return this.decorate(due);
  }

  async update(actor: AuthenticatedUser, id: string, dto: UpdatePaymentDueDto) {
    await this.get(actor, id);
    const data: Prisma.PaymentDueUpdateInput = {};
    if (dto.customerName !== undefined) data.customerName = dto.customerName.trim();
    if (dto.customerPhone !== undefined) data.customerPhone = dto.customerPhone.trim() || null;
    if (dto.productName !== undefined) data.productName = dto.productName.trim();
    if (dto.numberOfSheets !== undefined) data.numberOfSheets = dto.numberOfSheets;
    if (dto.orderDate !== undefined) data.orderDate = new Date(dto.orderDate);
    if (dto.note !== undefined) data.note = dto.note.trim() || null;
    const due = await this.prisma.paymentDue.update({ where: { id }, data });
    return this.decorate(due);
  }

  async markPaid(actor: AuthenticatedUser, id: string) {
    const current = await this.get(actor, id);
    if (current.status === PaymentDueStatus.PAID) return current;
    const due = await this.prisma.paymentDue.update({
      where: { id },
      data: { status: PaymentDueStatus.PAID, paidAt: new Date() },
    });
    return this.decorate(due);
  }

  async markPending(actor: AuthenticatedUser, id: string) {
    await this.get(actor, id);
    // Clear the reminder stamp so an overdue reopened due can alert again.
    const due = await this.prisma.paymentDue.update({
      where: { id },
      data: { status: PaymentDueStatus.PENDING, paidAt: null, reminderSentAt: null },
    });
    return this.decorate(due);
  }

  async remove(actor: AuthenticatedUser, id: string) {
    await this.get(actor, id);
    await this.prisma.paymentDue.update({ where: { id }, data: { deletedAt: new Date() } });
    return { ok: true };
  }

  // ---------- 21-day reminder ----------

  /**
   * Once a day: every pending due that is 21+ days past its order date and has
   * not yet been reminded turns into an in-app + web-push notification for the
   * org's Admins (owner). Fires once per due (reminderSentAt). Dues with no
   * active Admin to notify are left untouched, so they alert once one exists.
   */
  @Cron('0 6 * * *')
  async sendOverdueReminders(): Promise<void> {
    if (this.reminderRunning) return;
    this.reminderRunning = true;
    try {
      const cutoff = new Date(Date.now() - PAYMENT_DUE_OVERDUE_DAYS * DAY_MS);
      const due = await this.prisma.paymentDue.findMany({
        where: { status: PaymentDueStatus.PENDING, deletedAt: null, reminderSentAt: null, orderDate: { lte: cutoff } },
      });
      if (due.length === 0) return;

      const orgIds = [...new Set(due.map((d) => d.orgId))];
      const admins = await this.prisma.user.findMany({
        where: { orgId: { in: orgIds }, role: Role.ADMIN, status: UserStatus.ACTIVE, deletedAt: null },
        select: { id: true, orgId: true },
      });
      const adminsByOrg = new Map<string, string[]>();
      for (const a of admins) {
        if (!a.orgId) continue; // ADMIN rows always have an org; guards the nullable column type
        adminsByOrg.set(a.orgId, [...(adminsByOrg.get(a.orgId) ?? []), a.id]);
      }

      let created = 0;
      for (const d of due) {
        const recipients = adminsByOrg.get(d.orgId) ?? [];
        if (recipients.length === 0) continue; // retry once the org has an active Admin
        const days = this.daysSinceOrder(d.orderDate);
        await this.prisma.$transaction([
          this.prisma.notification.createMany({
            data: recipients.map((userId) => ({
              orgId: d.orgId,
              userId,
              type: NotificationType.PAYMENT_DUE,
              title: `Payment pending — ${d.customerName}`,
              message: `${d.numberOfSheets} sheet(s) of ${d.productName}, ordered ${d.orderDate.toLocaleDateString('en-IN')} (${days} days ago). Payment still not received.`,
            })),
          }),
          this.prisma.paymentDue.update({ where: { id: d.id }, data: { reminderSentAt: new Date() } }),
        ]);
        created += recipients.length;
      }
      this.logger.log(`Payment-due reminders: ${due.length} overdue, ${created} notification(s) created`);
    } catch (err) {
      this.logger.error(`Payment-due reminder sweep failed: ${err}`);
    } finally {
      this.reminderRunning = false;
    }
  }
}
