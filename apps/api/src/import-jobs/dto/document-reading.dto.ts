import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  Matches,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DOCUMENT_TYPES, type DocumentType } from '@vip/shared';
import { IsCurrencyCode, MAX_YEAR } from '../../common/validators';

/** The same ceiling as a cost line typed by hand. */
const MAX_AMOUNT = 1_000_000_000;

/** The vehicle fields staff confirmed. Only the fields sent are saved. */
export class ConfirmedVehicleFieldsDto {
  @IsOptional() @IsString() @MaxLength(32) vin?: string;
  @IsOptional() @IsString() @MaxLength(20) ukRegistration?: string;
  @IsOptional() @IsString() @MaxLength(80) make?: string;
  @IsOptional() @IsString() @MaxLength(80) model?: string;
  @IsOptional() @IsString() @MaxLength(120) variant?: string;
  @IsOptional() @IsString() @MaxLength(60) colour?: string;
  @IsOptional() @IsInt() @Min(1886) @Max(MAX_YEAR) year?: number;
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) mileage?: number;
  @IsOptional() @IsString() @MaxLength(60) fuelType?: string;
  @IsOptional() @IsString() @MaxLength(60) engineSize?: string;
  @IsOptional() @IsString() @MaxLength(60) bodyType?: string;

  /** As YYYY-MM-DD. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Enter the date as YYYY-MM-DD' })
  firstRegistrationDate?: string;
}

/** The purchase price staff confirmed, saved as a cost line on the job. */
export class ConfirmedCostDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  amount!: number;

  @IsOptional()
  @IsString()
  @IsCurrencyCode()
  currency?: string;

  /** The seller, kept as the cost line's supplier. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  supplier?: string;
}

export class ConfirmReadingDto {
  /** The document type staff confirmed. Left out, the type is not changed. */
  @IsOptional()
  @IsIn(DOCUMENT_TYPES)
  type?: DocumentType;

  @ValidateNested()
  @Type(() => ConfirmedVehicleFieldsDto)
  vehicle!: ConfirmedVehicleFieldsDto;

  /** Left out, no cost line is added. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ConfirmedCostDto)
  cost?: ConfirmedCostDto;
}
