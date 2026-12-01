import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  Max,
  Min,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  IsTimeZone,
} from 'class-validator';
import { MAX_LATE_WARNING_DAYS } from '@vip/shared';
import { IfSent, IsCountryCode, IsCurrencyCode } from '../../common/validators';

export class UpdateOrganisationDto {
  @IfSent()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  legalName?: string;

  @IfSent()
  @IsString()
  @MaxLength(80)
  brandName?: string;

  @IfSent()
  @IsString()
  @MaxLength(64)
  @IsTimeZone()
  timezone?: string;

  @IfSent()
  @IsString()
  @IsCurrencyCode()
  currency?: string;

  @IfSent()
  @IsString()
  @IsCountryCode()
  country?: string;

  /** Whether customers see the predicted delivery date in the portal. */
  @IfSent()
  @IsBoolean()
  portalShowsPredictedDelivery?: boolean;

  /** Whether staff get the morning briefing email. */
  @IfSent()
  @IsBoolean()
  briefingEnabled?: boolean;

  /** The hour, in the workspace's timezone, the briefing is sent from. */
  @IfSent()
  @IsInt()
  @Min(0)
  @Max(23)
  briefingHour?: number;

  /** Status codes whose drafted customer update is sent without waiting for staff. */
  @IfSent()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  autoSendStatuses?: string[];

  /** Days a job must be predicted late before staff are warned. */
  @IfSent()
  @IsInt()
  @Min(0)
  @Max(MAX_LATE_WARNING_DAYS)
  lateWarningDays?: number;
}
