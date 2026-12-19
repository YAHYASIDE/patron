import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray, IsBoolean, IsEmail, IsIn, IsISO31661Alpha2, IsOptional, IsString, IsUUID, Length, Matches,
} from 'class-validator';
import { CleanPersonName } from '../../../common/validation/person-name';
import { PaginationDto } from '../../../common/dto/pagination.dto';

export class CreateUserDto {
  @ApiProperty({ example: 'staff@example.com' })
  @IsEmail() email!: string;

  @ApiProperty({ minLength: 10, maxLength: 128 })
  @IsString() @Length(10, 128) password!: string;

  @ApiProperty({ example: ' Moussa Ba', minLength: 2, maxLength: 80 })
  @CleanPersonName() @IsString() @Length(2, 80) fullName!: string;

  @ApiPropertyOptional({ example: '+22212345678' })
  @IsOptional() @IsString() @Matches(/^\+[1-9]\d{7,14}$/) phone?: string;

  @ApiPropertyOptional({ enum: ['USD', 'EUR', 'MRU', 'XOF'] })
  @IsOptional() @IsIn(['USD', 'EUR', 'MRU', 'XOF']) defaultCurrency?: string;

  @ApiPropertyOptional({ type: [String], description: 'Role IDs to assign (defaults to customer)' })
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) roleIds?: string[];
}

/** Currencies a customer can keep on the account (the store's currency switch). */
const PROFILE_CURRENCIES = ['USD', 'EUR', 'MRU', 'XOF', 'DZD'];

/**
 * تعديل الزبون لملفه. لا رقم ولا بريد هنا: تغيير وسيلة الدخول بلا إثبات كان يُبقي
 * «موثّق» على رقم لم يُثبت؛ الرقم يُضاف ويوثَّق من /auth/phone/request-code فقط.
 */
export class UpdateUserDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 80 })
  @IsOptional() @CleanPersonName() @IsString() @Length(2, 80) fullName?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() avatarUrl?: string;

  @ApiPropertyOptional({ enum: ['ar', 'en', 'fr'] })
  @IsOptional() @IsIn(['ar', 'en', 'fr']) locale?: string;

  @ApiPropertyOptional({ enum: PROFILE_CURRENCIES })
  @IsOptional() @IsIn(PROFILE_CURRENCIES) defaultCurrency?: string;

  @ApiPropertyOptional({ example: 'MR', description: 'ISO-3166 alpha-2, uppercase' })
  @IsOptional() @Matches(/^[A-Z]{2}$/) @IsISO31661Alpha2() country?: string;

  @ApiPropertyOptional({ example: 'Nouakchott', minLength: 1, maxLength: 60 })
  @IsOptional() @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value))
  @IsString() @Length(1, 60)
  @Matches(/^[\p{L}\p{M}][\p{L}\p{M} '’-]*$/u, { message: 'city may contain letters and spaces only' })
  city?: string;
}

export class AdminUpdateUserDto extends UpdateUserDto {
  @ApiPropertyOptional({ example: '+22212345678', description: 'Staff accounts: owner or roles.manage only' })
  @IsOptional() @IsString() @Matches(/^\+[1-9]\d{7,14}$/) phone?: string;

  @ApiPropertyOptional({ description: 'Enable or disable the account' })
  @IsOptional() @IsBoolean() isActive?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Replace the role assignments' })
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) roleIds?: string[];
}

export class BlockUserDto {
  @ApiProperty({ description: 'true = block, false = unblock' })
  @IsBoolean() blocked!: boolean;

  @ApiPropertyOptional({ minLength: 3, maxLength: 200 })
  @IsOptional() @IsString() @Length(3, 200) reason?: string;
}

export class QueryUsersDto extends PaginationDto {
  @ApiPropertyOptional()
  @IsOptional() @Type(() => Boolean) @IsBoolean() isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional() @Type(() => Boolean) @IsBoolean() isBlocked?: boolean;

  @ApiPropertyOptional({ description: 'Filter by role name' })
  @IsOptional() @IsString() role?: string;

  @ApiPropertyOptional({ enum: ['new', 'active', 'vip', 'dormant'], description: 'Customer segment (dashboard)' })
  @IsOptional() @IsIn(['new', 'active', 'vip', 'dormant']) segment?: 'new' | 'active' | 'vip' | 'dormant';
}
