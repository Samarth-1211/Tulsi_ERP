import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { MAX_QUANTITY } from '../../../common/utils/limits.util';

/** A customer's unpaid order, tracked only as a number of sheets — never an amount. */
export class CreatePaymentDueDto {
  @ApiProperty({ example: 'Sharma Hardware' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  customerName!: string;

  @ApiProperty({ required: false, example: '9876543210' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  customerPhone?: string;

  @ApiProperty({ example: 'Century Club Prime BWP 18mm' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  productName!: string;

  @ApiProperty({ example: 50, description: 'Number of sheets still unpaid' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_QUANTITY)
  numberOfSheets!: number;

  @ApiProperty({ example: '2026-11-20', description: 'Order date (YYYY-MM-DD). The 21-day reminder counts from here.' })
  @IsDateString()
  orderDate!: string;

  @ApiProperty({ required: false, example: 'Payment promised after Diwali' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class UpdatePaymentDueDto extends PartialType(CreatePaymentDueDto) {}

export const PAYMENT_DUE_STATUS_FILTERS = ['PENDING', 'PAID', 'ALL'] as const;

export class PaymentDueQueryDto {
  @ApiProperty({ required: false, enum: PAYMENT_DUE_STATUS_FILTERS, default: 'PENDING' })
  @IsOptional()
  @IsIn(PAYMENT_DUE_STATUS_FILTERS)
  status?: string;

  @ApiProperty({ required: false, description: '"true" = only dues 21+ days past their order date and still pending' })
  @IsOptional()
  @IsIn(['true', 'false'])
  overdueOnly?: string;

  @ApiProperty({ required: false, description: 'Customer name, phone or product contains' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiProperty({ required: false, default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number = 1;
  @ApiProperty({ required: false, default: 25 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) pageSize?: number = 25;
}

export class DeletePaymentDueDto {
  @ApiProperty({ example: 'delete' })
  @IsString()
  @Matches(/^delete$/i, { message: 'Type "delete" to confirm this deletion.' })
  confirmation!: string;
}
