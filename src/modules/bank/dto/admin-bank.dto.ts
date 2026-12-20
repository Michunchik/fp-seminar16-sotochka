import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class AdminSearchTasksDto {
  @IsOptional() @IsString() subject?: string;
  @IsOptional() @IsString() exam_type?: string;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() exam_task_type?: string;
  @IsOptional() @IsString() theme?: string;
  @IsOptional() @IsString() answer_type?: string;
  @IsOptional() @IsIn(['all', 'yes', 'no']) verified?: 'all' | 'yes' | 'no';
  @IsOptional() @IsIn(['all', 'yes', 'no']) has_answer?: 'all' | 'yes' | 'no';
  @IsOptional() @IsIn(['all', 'yes', 'no']) has_solution?: 'all' | 'yes' | 'no';

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  missing_exam_type?: boolean;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  only_deleted?: boolean;

  @IsOptional() @IsString() q?: string;

  @IsOptional()
  @IsIn(['updatedAt', 'order', '_id', 'exam_task_type'])
  sortBy?: 'updatedAt' | 'order' | '_id' | 'exam_task_type' = 'updatedAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDir?: 'asc' | 'desc' = 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;
}

export class AdminCreateTaskDto {
  @IsString() condition: string;
  @IsString() subject: string;

  @IsOptional() @IsString() exam_type?: string;
  @IsOptional() @IsString() exam_task_type?: string | null;
  @IsOptional() @IsString() theme?: string | null;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() source_id?: string | null;
  @IsOptional() @IsString() guid?: string;
  @IsOptional() @IsString() answer_type?: string;
  @IsOptional() @IsString() answer?: string;
  @IsOptional() @IsArray() answers?: any[];
  @IsOptional() @IsArray() condition_images?: string[];
  @IsOptional() @IsArray() solution_images?: string[];
  @IsOptional() @IsArray() answer_files?: string[];
  @IsOptional() @IsString() solution?: string | null;
  @IsOptional() @IsBoolean() is_detailed_answer?: boolean;
  @IsOptional() @IsBoolean() verified_answer?: boolean;
  @IsOptional() @IsString() level?: string | null;
  @IsOptional() @Type(() => Number) @IsNumber() points?: number;
  @IsOptional() @IsArray() options?: any[];
  @IsOptional() @IsBoolean() forceCreate?: boolean;
}

export class AdminUpdateTaskDto {
  @IsOptional() @IsString() condition?: string;
  @IsOptional() @IsString() subject?: string;
  @IsOptional() @IsString() exam_type?: string;
  @IsOptional() @IsString() exam_task_type?: string | null;
  @IsOptional() @IsString() theme?: string | null;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() source_id?: string | null;
  @IsOptional() @IsString() answer_type?: string;
  @IsOptional() @IsString() answer?: string;
  @IsOptional() @IsArray() answers?: any[];
  @IsOptional() @IsArray() condition_images?: string[];
  @IsOptional() @IsArray() solution_images?: string[];
  @IsOptional() @IsArray() answer_files?: string[];
  @IsOptional() @IsString() solution?: string | null;
  @IsOptional() @IsBoolean() is_detailed_answer?: boolean;
  @IsOptional() @IsBoolean() verified_answer?: boolean;
  @IsOptional() @IsString() level?: string | null;
  @IsOptional() @Type(() => Number) @IsNumber() points?: number;
  @IsOptional() @IsArray() options?: any[];
}

export class AdminBulkPatchDto {
  @IsOptional() @IsString() subject?: string;
  @IsOptional() @IsString() exam_type?: string;
  @IsOptional() @IsString() exam_task_type?: string | null;
  @IsOptional() @IsString() theme?: string | null;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsString() level?: string | null;
  @IsOptional() @IsString() answer_type?: string;
  @IsOptional() @IsBoolean() verified_answer?: boolean;
}

export class AdminBulkActionDto {
  @IsArray()
  @IsString({ each: true })
  ids: string[];

  @IsIn(['set_meta', 'soft_delete', 'restore', 'hard_delete'])
  action: 'set_meta' | 'soft_delete' | 'restore' | 'hard_delete';

  @IsOptional()
  @IsObject()
  patch?: AdminBulkPatchDto;
}

export class AdminSyncSnapshotsDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  snapshotIds?: string[];
}

export class AdminImportTasksDto {
  @IsArray()
  tasks: Record<string, any>[];

  @IsOptional() @IsString() defaultSubject?: string;
  @IsOptional() @IsString() defaultSource?: string;
  @IsOptional() @IsString() defaultExamType?: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean = false;

  @IsOptional()
  @IsIn(['smart_enrich', 'skip', 'overwrite'])
  mergePolicy?: 'smart_enrich' | 'skip' | 'overwrite' = 'smart_enrich';

  @IsOptional() @IsString() batchLabel?: string;
}

export class AdminDuplicatesQueryDto {
  @IsString()
  subject: string;

  @IsOptional() @IsString() exam_type?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.5)
  @Max(1)
  threshold?: number = 0.85;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 40;

  @IsOptional()
  @IsIn(['all', 'exact', 'near'])
  mode?: 'all' | 'exact' | 'near' = 'all';
}

export class AdminMergeDuplicatesDto {
  @IsString()
  primaryId: string;

  @IsArray()
  @IsString({ each: true })
  duplicateIds: string[];

  @IsOptional()
  @IsObject()
  fieldOverrides?: Record<string, any>;

  @IsOptional()
  @IsBoolean()
  syncSnapshots?: boolean = true;
}

export class AdminDismissDuplicateDto {
  @IsString() taskIdA: string;
  @IsString() taskIdB: string;
}

export class AdminAuditQueryDto {
  @IsOptional() @IsString() action?: string;
  @IsOptional() @IsString() taskId?: string;
  @IsOptional() @IsString() q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;
}

export class AdminBackfillHashesDto {
  @ApiPropertyOptional({ default: 2000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(5000)
  batchSize?: number = 2000;
}
