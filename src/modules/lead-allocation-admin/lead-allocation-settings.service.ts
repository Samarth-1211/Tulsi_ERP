import { BadRequestException, Injectable } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { UpdateAllocationSettingsDto } from './dto/update-allocation-settings.dto';
import { SetAllocationWeightsDto } from './dto/set-allocation-weights.dto';

/** Roles that can receive auto-allocated leads (match ALLOCATION_TARGET_ROLES). */
const ALLOCATION_ROLES = [Role.MANAGER, Role.CALLER];

const SETTINGS_SELECT = {
  allocationMode: true,
  allocationTargetRole: true,
  allocateOnlyCheckedIn: true,
  autoReallocateLostLeads: true,
  updatedAt: true,
} as const;

/** GET/PATCH /settings/allocation — the org's OrgSettings allocation fields (row created on first use). */
@Injectable()
export class LeadAllocationSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  get(actor: AuthenticatedUser) {
    return this.prisma.orgSettings.upsert({
      where: { orgId: actor.orgId },
      create: { orgId: actor.orgId },
      update: {},
      select: SETTINGS_SELECT,
    });
  }

  update(actor: AuthenticatedUser, dto: UpdateAllocationSettingsDto) {
    return this.prisma.orgSettings.upsert({
      where: { orgId: actor.orgId },
      create: { orgId: actor.orgId, ...dto },
      update: dto,
      select: SETTINGS_SELECT,
    });
  }

  /** The org's allocation-eligible people with their weighted round-robin share. */
  getWeights(actor: AuthenticatedUser) {
    return this.prisma.user.findMany({
      where: { orgId: actor.orgId, deletedAt: null, status: UserStatus.ACTIVE, role: { in: ALLOCATION_ROLES } },
      select: { id: true, name: true, role: true, employeeCode: true, leadAllocationWeight: true, roundRobinAssignedCount: true },
      orderBy: [{ role: 'asc' }, { name: 'asc' }],
    });
  }

  /**
   * Set the weighted round-robin shares. Every listed user must be an active
   * CALLER/MANAGER in the caller's org. Resets the running counters so the new
   * ratio takes effect from now (no catch-up burst from past allocation).
   */
  async setWeights(actor: AuthenticatedUser, dto: SetAllocationWeightsDto) {
    const ids = dto.weights.map((w) => w.userId);
    if (ids.length === 0) return this.getWeights(actor);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('A user appears more than once');

    const valid = await this.prisma.user.findMany({
      where: { id: { in: ids }, orgId: actor.orgId, deletedAt: null, status: UserStatus.ACTIVE, role: { in: ALLOCATION_ROLES } },
      select: { id: true },
    });
    if (valid.length !== ids.length) {
      throw new BadRequestException('Some users are not active allocation targets in your organization');
    }

    await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { orgId: actor.orgId, deletedAt: null, role: { in: ALLOCATION_ROLES } },
        data: { roundRobinAssignedCount: 0 },
      }),
      ...dto.weights.map((w) => this.prisma.user.update({ where: { id: w.userId }, data: { leadAllocationWeight: w.weight } })),
    ]);
    return this.getWeights(actor);
  }
}
