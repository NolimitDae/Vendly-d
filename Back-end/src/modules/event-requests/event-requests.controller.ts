import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { GetUser } from 'src/modules/auth/decorators/get-user.decorator';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { EventRequestsService } from './event-requests.service';

export class CreateEventRequestDto {
  @ApiProperty() @IsString() category_id: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(255) location: string;
  @ApiProperty() @IsDateString() event_date: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(1_000_000) budget?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100_000) guests?: number;
  @ApiProperty() @IsString() @MinLength(10) @MaxLength(2000) details: string;
}

export class RespondToRequestDto {
  @ApiProperty() @IsString() listing_id: string;
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(1) amount: number;
  @ApiProperty() @IsString() @MinLength(10) @MaxLength(2000) message: string;
}

@ApiTags('event-requests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('event-requests')
export class EventRequestsController {
  constructor(private readonly service: EventRequestsService) {}

  /** A customer asks for quotes */
  @Post()
  create(@GetUser() user: any, @Body() dto: CreateEventRequestDto) {
    return this.service.create(user.id, dto);
  }

  /** The customer's own requests with the quotes they got */
  @Get('mine')
  mine(@GetUser() user: any) {
    return this.service.mine(user.id);
  }

  /** Requests a vendor can quote */
  @Get('for-vendor')
  forVendor(@GetUser() user: any) {
    return this.service.forVendor(user.id);
  }

  @Post(':id/close')
  close(@GetUser() user: any, @Param('id') id: string) {
    return this.service.close(user.id, id);
  }

  @Post(':id/respond')
  respond(@GetUser() user: any, @Param('id') id: string, @Body() dto: RespondToRequestDto) {
    return this.service.respond(user.id, id, dto);
  }
}
