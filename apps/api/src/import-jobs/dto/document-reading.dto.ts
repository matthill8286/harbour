import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DOCUMENT_TYPES, type DocumentType } from '@vip/shared';
import { MAX_YEAR } from '../../common/validators';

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
}

export class ConfirmReadingDto {
  /** The document type staff confirmed. Left out, the type is not changed. */
  @IsOptional()
  @IsIn(DOCUMENT_TYPES)
  type?: DocumentType;

  @ValidateNested()
  @Type(() => ConfirmedVehicleFieldsDto)
  vehicle!: ConfirmedVehicleFieldsDto;
}
