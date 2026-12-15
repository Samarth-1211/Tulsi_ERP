import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { Roles } from '../../../common/decorators/roles.decorator';
import { AuthenticatedUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { CreatePaymentDueDto, DeletePaymentDueDto, PaymentDueQueryDto, UpdatePaymentDueDto } from '../dto/payment-due.dto';
import { PaymentsService } from '../services/payments.service';

/** Payment dues are confidential to the owner — Admin only. Tracked in sheets, never amounts. */
@ApiTags('payment-dues')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('payment-dues')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @ApiOperation({ summary: 'List payment dues (status, overdueOnly, search, paging)' })
  list(@CurrentUser() actor: AuthenticatedUser, @Query() query: PaymentDueQueryDto) {
    return this.payments.list(actor, query);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Totals: pending dues, sheets pending, overdue (21+ days), paid' })
  summary(@CurrentUser() actor: AuthenticatedUser) {
    return this.payments.summary(actor);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One payment due' })
  get(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string) {
    return this.payments.get(actor, id);
  }

  @Post()
  @ApiOperation({ summary: 'Record a payment due (customer, product, number of sheets, order date)' })
  create(@CurrentUser() actor: AuthenticatedUser, @Body() dto: CreatePaymentDueDto) {
    return this.payments.create(actor, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a payment due' })
  update(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdatePaymentDueDto) {
    return this.payments.update(actor, id, dto);
  }

  @Post(':id/paid')
  @ApiOperation({ summary: 'Mark the due as paid' })
  markPaid(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string) {
    return this.payments.markPaid(actor, id);
  }

  @Post(':id/pending')
  @ApiOperation({ summary: 'Reopen a paid due (back to pending)' })
  markPending(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string) {
    return this.payments.markPending(actor, id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Soft-delete a payment due — body { "confirmation": "delete" }' })
  remove(@CurrentUser() actor: AuthenticatedUser, @Param('id') id: string, @Body() _dto: DeletePaymentDueDto) {
    return this.payments.remove(actor, id);
  }
}
