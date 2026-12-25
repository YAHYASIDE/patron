import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail, IsIn, IsObject, IsOptional, IsString, IsUUID, Length, Matches, MinLength, ValidateIf,
} from 'class-validator';
import { CleanPersonName } from '../../../common/validation/person-name';

const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{10,}$/;
const PASSWORD_MSG = 'Password needs 10+ chars with upper, lower and a digit';
const CODE_RULE = /^\d{6}$/;
const CODE_MSG = 'The code is 6 digits';
const SECOND_FACTOR_RULE = /^(\d{6}|[a-z0-9]{10})$/;
const SECOND_FACTOR_MSG = 'The code is 6 digits or a 10-character backup code';
/** أطول رمز تجديد مقبول (ما نصدره 64 حرفًا base64url). */
export const REFRESH_TOKEN_MAX = 256;

export class RegisterDto {
  @ApiProperty({ example: 'customer@example.com' })
  @IsEmail() email!: string;

  @ApiProperty({ example: 'Str0ngPass!', minLength: 10, description: PASSWORD_MSG })
  @IsString() @MinLength(10) @Length(10, 128)
  @Matches(PASSWORD_RULE, { message: PASSWORD_MSG })
  password!: string;

  @ApiProperty({ example: 'Amina Sy', minLength: 2, maxLength: 80 })
  @CleanPersonName() @IsString() @Length(2, 80) fullName!: string;

  // لا رقم هاتف عند التسجيل بالبريد: رقم غير مُثبت كان يحجز رقم غيره على حساب المسجّل.
  // الرقم يُضاف ويوثَّق بعد الدخول من /auth/phone/request-code فقط.

  @ApiPropertyOptional({ enum: ['USD', 'EUR', 'MRU', 'XOF'] })
  @IsOptional() @IsIn(['USD', 'EUR', 'MRU', 'XOF']) currency?: string;

  @ApiPropertyOptional({ enum: ['ar', 'en', 'fr'] })
  @IsOptional() @IsIn(['ar', 'en', 'fr']) locale?: string;

  @ApiPropertyOptional({ example: 'K7MXQ2', description: 'Referral code from a ?ref= link; kept only for a new account' })
  @IsOptional() @IsString() @Length(0, 24) ref?: string;

  @ApiPropertyOptional({ example: 'iPhone 15 · Safari' })
  @IsOptional() @IsString() @Length(0, 120) deviceInfo?: string;
}

const E164 = /^\+[1-9]\d{7,14}$/;
const E164_MSG = 'Phone must be E.164, e.g. +22212345678';
// Arabic or Latin letters (accents included), spaces and the usual name punctuation
const FULL_NAME = /^[\p{Script=Arabic}\p{Script=Latin}][\p{Script=Arabic}\p{Script=Latin}\p{M}\s'’.-]{1,79}$/u;
const FULL_NAME_MSG = 'Full name must be written in Arabic or French letters';

export class PhoneStartDto {
  @ApiProperty({ example: '+22222123456', description: 'WhatsApp number, E.164' })
  @IsString() @Matches(E164, { message: E164_MSG }) phone!: string;

  @ApiPropertyOptional({ example: 'سيدي أحمد', description: 'Required for a new number; ignored for an existing account' })
  @IsOptional() @CleanPersonName() @IsString() @Length(2, 80) @Matches(FULL_NAME, { message: FULL_NAME_MSG }) fullName?: string;

  @ApiPropertyOptional({ enum: ['ar', 'fr', 'en'] })
  @IsOptional() @IsIn(['ar', 'fr', 'en']) locale?: string;

  @ApiPropertyOptional({ example: 'iPhone 15 · Safari' })
  @IsOptional() @IsString() @Length(0, 120) deviceInfo?: string;

  @ApiPropertyOptional({ example: 'K7MXQ2', description: 'Referral code from a ?ref= link; kept only for a new account' })
  @IsOptional() @IsString() @Length(0, 24) ref?: string;
}

export class PhoneLoginDto {
  @ApiProperty({ example: '+22222123456' })
  @IsString() @Matches(E164, { message: E164_MSG }) phone!: string;

  @ApiProperty({ example: '123456', minLength: 6, maxLength: 6 })
  @IsString() @Matches(CODE_RULE, { message: CODE_MSG }) code!: string;

  @ApiPropertyOptional({ example: 'iPhone 15 · Safari' })
  @IsOptional() @IsString() @Length(0, 120) deviceInfo?: string;
}

export class RequestPhoneCodeDto {
  @ApiPropertyOptional({ example: '+22222123456', description: 'Only for an account that has no number yet' })
  @IsOptional() @IsString() @Matches(E164, { message: E164_MSG }) phone?: string;
}

export class LoginDto {
  @ApiPropertyOptional({ example: 'customer@example.com', description: 'Older clients: the email. Prefer `identifier`.' })
  @ValidateIf((o) => o.identifier === undefined)
  @IsEmail() email?: string;

  @ApiPropertyOptional({ example: '+22222123456', description: 'An email or an E.164 phone number' })
  @IsOptional() @IsString() @Length(3, 254) identifier?: string;

  @ApiProperty({ example: 'Str0ngPass!' })
  @IsString() @Length(1, 128) password!: string;

  @ApiPropertyOptional({ example: 'iPhone 15 · Safari', description: 'Free-text device label for the session list' })
  @IsOptional() @IsString() @Length(0, 120) deviceInfo?: string;

  // رمز التحقق بخطوتين لحساب فعّله: 6 أرقام من تطبيق المصادقة أو رمز احتياطي من 10 أحرف
  @ApiPropertyOptional({ example: '123456', description: 'Two-step code (6 digits) or a backup code (10 chars [a-z0-9])' })
  @IsOptional() @IsString() @Matches(SECOND_FACTOR_RULE, { message: SECOND_FACTOR_MSG }) totp?: string;
}

export class EnableTwoFactorDto {
  @ApiProperty({ example: '123456', description: 'A code from the authenticator app' })
  @IsString() @Matches(CODE_RULE, { message: CODE_MSG }) code!: string;
}

export class DisableTwoFactorDto {
  @ApiProperty({ example: 'Str0ngPass!' })
  @IsString() @Length(1, 128) password!: string;

  @ApiProperty({ example: '123456', description: 'A code from the authenticator app or a backup code' })
  @IsString() @Matches(SECOND_FACTOR_RULE, { message: SECOND_FACTOR_MSG }) code!: string;
}

export class RefreshDto {
  // الرمز الذي نصدره 64 حرفًا؛ حد أعلى يمنع إرسال نص ضخم يُحسب له SHA-256 ويُبحث عنه
  @ApiProperty({ description: 'The opaque refresh token returned at login', maxLength: REFRESH_TOKEN_MAX })
  @IsString() @Length(1, REFRESH_TOKEN_MAX) refreshToken!: string;
}

export class ChangePasswordDto {
  @ApiProperty({ example: 'Str0ngPass!' })
  @IsString() @Length(1, 128) currentPassword!: string;

  @ApiProperty({ example: 'N3wStr0ngPass!', description: PASSWORD_MSG })
  @IsString() @Length(10, 128) @Matches(PASSWORD_RULE, { message: PASSWORD_MSG })
  newPassword!: string;
}

/** First password for an account that signs in by WhatsApp number (verified first). */
export class SetPasswordDto {
  @ApiProperty({ example: 'N3wStr0ngPass!', description: PASSWORD_MSG })
  @IsString() @Length(10, 128) @Matches(PASSWORD_RULE, { message: PASSWORD_MSG })
  newPassword!: string;
}

export class VerifyCodeDto {
  @ApiProperty({ example: '123456', minLength: 6, maxLength: 6 })
  @IsString() @Matches(CODE_RULE, { message: CODE_MSG }) code!: string;
}

export class ForgotPasswordDto {
  @ApiPropertyOptional({ example: 'customer@example.com', description: 'Older clients: the email. Prefer `identifier`.' })
  @ValidateIf((o) => o.identifier === undefined)
  @IsEmail() email?: string;

  @ApiPropertyOptional({ example: '+22222123456', description: 'An email or an E.164 phone number' })
  @IsOptional() @IsString() @Length(3, 254) identifier?: string;
}

export class ResetPasswordDto {
  @ApiPropertyOptional({ example: 'customer@example.com', description: 'Older clients: the email. Prefer `identifier`.' })
  @ValidateIf((o) => o.identifier === undefined)
  @IsEmail() email?: string;

  @ApiPropertyOptional({ example: '+22222123456', description: 'The email or number the code was sent to' })
  @IsOptional() @IsString() @Length(3, 254) identifier?: string;

  @ApiProperty({ example: '123456', minLength: 6, maxLength: 6 })
  @IsString() @Matches(CODE_RULE, { message: CODE_MSG }) code!: string;

  @ApiProperty({ example: 'N3wStr0ngPass!', description: PASSWORD_MSG })
  @IsString() @Length(10, 128) @Matches(PASSWORD_RULE, { message: PASSWORD_MSG })
  newPassword!: string;
}

// ─────────────── Support-assisted recovery ───────────────

export class RecoveryRequestDto {
  @ApiProperty({ example: '+22222123456', description: 'The number or email the lost account used' })
  @IsString() @Length(3, 254) contact!: string;

  @ApiProperty({ example: 'سيدي أحمد' })
  @CleanPersonName() @IsString() @Length(2, 80) fullName!: string;

  @ApiProperty({ example: 'Last order PTN-20261001-000123, 500 MRU, PUBG UC', description: 'What proves the account is yours' })
  @IsString() @Length(10, 1000) proof!: string;

  @ApiPropertyOptional({ example: '+22233123456', description: 'Where the reset code should go if the old contact is lost' })
  @IsOptional() @IsString() @Length(3, 254) newContact?: string;
}

export class RecoveryCompleteDto {
  @ApiProperty({ example: '+22233123456', description: 'The number or email the recovery code was sent to' })
  @IsString() @Length(3, 254) contact!: string;

  @ApiProperty({ example: '123456' })
  @IsString() @Matches(CODE_RULE, { message: CODE_MSG }) code!: string;

  @ApiProperty({ example: 'N3wStr0ngPass!', description: PASSWORD_MSG })
  @IsString() @Length(10, 128) @Matches(PASSWORD_RULE, { message: PASSWORD_MSG })
  newPassword!: string;
}

export class RecoveryReviewDto {
  @ApiPropertyOptional({ example: 'Matched the last two orders', description: 'Staff note (never a code or a password)' })
  @IsOptional() @IsString() @Length(0, 500) note?: string;
}

export class RecoveryListQuery {
  @ApiPropertyOptional({ enum: ['PENDING', 'VERIFIED', 'REJECTED', 'COMPLETED'] })
  @IsOptional() @IsIn(['PENDING', 'VERIFIED', 'REJECTED', 'COMPLETED']) status?: 'PENDING' | 'VERIFIED' | 'REJECTED' | 'COMPLETED';
}

// ─────────────── Passkeys (WebAuthn) ───────────────

export class PasskeyRegisterVerifyDto {
  @ApiProperty() @IsUUID() challengeId!: string;

  @ApiProperty({ description: 'The browser\'s RegistrationResponseJSON' })
  @IsObject() response!: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'iPhone 15' })
  @IsOptional() @IsString() @Length(0, 60) deviceName?: string;
}

export class PasskeyLoginVerifyDto {
  @ApiProperty() @IsUUID() challengeId!: string;

  @ApiProperty({ description: 'The browser\'s AuthenticationResponseJSON' })
  @IsObject() response!: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'iPhone 15 · Safari' })
  @IsOptional() @IsString() @Length(0, 120) deviceInfo?: string;
}

export class ResetCodeBudgetDto {
  // بلا مجموعة: تُعاد المجموعتان (الدخول/الاستعادة والتوثيق)
  @ApiPropertyOptional({ enum: ['access', 'verify'], description: 'access = sign-in and password reset codes; verify = number/email verification' })
  @IsOptional() @IsIn(['access', 'verify']) group?: 'access' | 'verify';
}
