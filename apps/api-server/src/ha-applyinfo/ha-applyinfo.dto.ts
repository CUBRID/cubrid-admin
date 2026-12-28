import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, Matches } from 'class-validator';

// The names CMS takes (design 6.1): a database or a node name.
const NAME = /^[A-Za-z0-9_.-]+$/;

/** POC (HA applyinfo): the HA databases of this host to read, every peer node of each at once. */
export class HaApplyInfoAllDto {
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @Matches(NAME, { each: true })
  dbNames: string[];

  @IsOptional()
  @IsBoolean()
  includeReplicaPeers?: boolean;
}
