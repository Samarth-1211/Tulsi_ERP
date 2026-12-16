import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsString, Max, Min, ValidateNested } from 'class-validator';

export class AllocationWeightDto {
  @ApiProperty({ description: 'User id of an active CALLER or MANAGER in the org' })
  @IsString()
  userId!: string;

  @ApiProperty({ example: 2, description: 'Share of auto-assigned leads. 1 = normal, higher = more, 0 = paused (gets none). 0–100.' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  weight!: number;
}

/** PATCH /settings/allocation/weights — set the weighted round-robin shares. */
export class SetAllocationWeightsDto {
  @ApiProperty({ type: [AllocationWeightDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => AllocationWeightDto)
  weights!: AllocationWeightDto[];
}
