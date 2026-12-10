import { StrongPassword } from '../../../common/validators/strong-password.decorator';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';

export class UpdateProfileDto {
  @ApiProperty({ required: false, example: 'Ramesh Kumar' })
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  name?: string;

  @ApiProperty({ required: false, example: '+919876543210' })
  @IsOptional()
  @Matches(/^\+?[0-9]{7,15}$/, { message: 'phone must be a valid phone number' })
  phone?: string;

  @ApiProperty({ required: false, example: 'https://cdn.example.com/avatars/u123.jpg' })
  @IsOptional()
  @IsString()
  photoUrl?: string;
}

export class UpdateEmployeeCodeDto {
  @ApiProperty({ example: 'EMP-0042' })
  @IsString()
  employeeCode!: string;
}

export class ChangeEmailDto {
  // Lower-cased because login looks accounts up by email.toLowerCase().
  @ApiProperty({ example: 'new-email@example.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  newEmail!: string;

  @ApiProperty({ description: 'Current password, required to confirm this change' })
  @IsNotEmpty()
  @IsString()
  currentPassword!: string;
}

export class ChangePasswordDto {
  @ApiProperty({ description: "The account's current password" })
  @IsNotEmpty()
  @IsString()
  currentPassword!: string;

  @ApiProperty({ example: 'NewStrongPass123' })
  @StrongPassword()
  newPassword!: string;
}

/** Admin editing another employee's details. Email is changed separately, through an OTP. */
export class AdminUpdateEmployeeDto {
  @ApiProperty({ required: false, example: 'Ramesh Kumar' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  name?: string;

  // null clears the stored number; omitting the field leaves it unchanged.
  @ApiProperty({ required: false, nullable: true, example: '+919876543210' })
  @IsOptional()
  @Matches(/^\+?[0-9]{7,15}$/, { message: 'phone must be a valid phone number' })
  phone?: string | null;

  // null or '' clears the code; omitting the field leaves it unchanged.
  @ApiProperty({ required: false, nullable: true, example: 'EMP-0042' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || null : value))
  @IsOptional()
  @IsString()
  employeeCode?: string | null;
}

export class AdminEmailOtpDto {
  // Lower-cased because login looks accounts up by email.toLowerCase().
  @ApiProperty({ example: 'new-email@example.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  newEmail!: string;
}

export class AdminVerifyEmailOtpDto {
  @ApiProperty({ example: '482913', description: 'The 6-digit code emailed to the new address' })
  @Matches(/^\d{6}$/, { message: 'otp must be 6 digits' })
  otp!: string;
}
