import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsInt, IsIP, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';

/**
 * Validated request body for HaController's heartbeat-list endpoint.
 * Mirrors HeartbeatListClientRequest (libs/api-interfaces).
 *
 * @category DTOs
 * @since 1.0.0
 */
export class HeartbeatListDto {
  @IsString()
  @IsNotEmpty()
  dbmodeall: string;
}

/** POC: one node reached over ssh (a new node or an existing one), checked with its confirmed host key. */
export class HaSshNodeDto {
  @IsString()
  @IsNotEmpty()
  host: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  sshPort: number;

  @IsString()
  @IsNotEmpty()
  osUser: string;

  @IsString()
  @IsNotEmpty()
  osPassword: string;

  @IsString()
  @IsNotEmpty()
  hostKeyFingerprint: string;

  /** The node's IPv4 address: CMS logs in to it there (and checks its host key there); its name stays `host`. */
  @IsOptional()
  @IsIP('4')
  ip?: string;
}

/** POC (HA node add): a server to add, with its role in the HA group. */
export class HaNewNodeDto extends HaSshNodeDto {
  @IsIn(['slave', 'replica'])
  role: 'slave' | 'replica';
}

/**
 * POC (HA node add): the check of one node (CMS ha_task, action check_node): one to add with its role, an existing one
 * without. The first call has no key and no password and gets the node's host key; the next one has the key the user
 * confirmed and the password, which is not saved and which the log hides (its key contains "pass").
 */
export class HaCheckNodeDto {
  @IsString()
  @IsNotEmpty()
  host: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  sshPort: number;

  @IsString()
  @IsNotEmpty()
  osUser: string;

  @IsOptional()
  @IsString()
  osPassword?: string;

  @IsOptional()
  @IsString()
  hostKeyFingerprint?: string;

  /** The node's IPv4 address: CMS logs in to it there (and checks its host key there); its name stays `host`. */
  @IsOptional()
  @IsIP('4')
  ip?: string;

  @IsOptional()
  @IsIn(['slave', 'replica'])
  role?: 'slave' | 'replica';

  /** Single host only: the databases to put in HA. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  dbNames?: string[];
}

/** POC (HA node add): the check of this host (CMS ha_task, action check_server); it needs no node's login. */
export class HaCheckServerDto {
  /** Single host only: the databases to put in HA. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  dbNames?: string[];

  /**
   * The databases to look for tables without a primary key in (HA does not replicate them). The server adds the
   * login of each one the user is logged in to now; never a saved login alone.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  checkDbNames?: string[];
}

/** POC (HA node add): a host name and the IPv4 address the nodes are to find for it (cubrid_hosts.conf). */
export class HaHostsEntryDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsIP('4')
  ip: string;
}

/**
 * POC (HA node add): the nodes and options of a node add, for the check of the options (CMS ha_task, action
 * check_options). A single (non-HA) host is first promoted to an HA master with `dbNames`.
 */
export class HaCheckOptionsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => HaNewNodeDto)
  newNodes: HaNewNodeDto[];

  /** Every other node of the group (CMS takes their roles from this host's settings). */
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => HaSshNodeDto)
  existingNodes: HaSshNodeDto[];

  /** Single host only: the databases to put in HA (the new ha_db_list). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  dbNames?: string[];

  @IsOptional()
  @IsBoolean()
  rollbackConvert?: boolean;

  @IsOptional()
  @IsBoolean()
  startHa?: boolean;

  /**
   * cubrid_hosts: the job writes cubrid_hosts.conf on every node, for them to find each other by host name.
   * Without it the script keeps the way the group has now.
   */
  @IsOptional()
  @IsIn(['cubrid_hosts'])
  nameResolution?: 'cubrid_hosts';

  /** The addresses the user gave or corrected in the plan's host name table. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(256)
  @ValidateNested({ each: true })
  @Type(() => HaHostsEntryDto)
  hostsEntries?: HaHostsEntryDto[];

  /** On a failure or cancel the run undoes what it changed (off: it stops there and reports); the plan says what that does. */
  @IsOptional()
  @IsBoolean()
  autoRollback?: boolean;

  /** Whether the nodes the job sets up get heartbeat in cubrid.conf [service] service= (CMS's default: yes). */
  @IsOptional()
  @IsBoolean()
  serviceHeartbeat?: boolean;

  /** MB per second for each backup sent to a new node; 0: no limit. Without it CMS's default applies. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99999)
  transferLimitMbPerSec?: number;
}

/**
 * POC (HA node add): new slaves and replicas for this host's HA group in one job. `plan` checks every node and returns
 * what run would do, changing nothing; `run` does it. The confirmations go only with run (the ones the plan asked for).
 */
export class HaAddNodesDto extends HaCheckOptionsDto {
  @IsIn(['plan', 'run'])
  action: 'plan' | 'run';

  @IsOptional()
  @IsBoolean()
  confirmMasterRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  confirmOtherDbRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  confirmNewNodeDbRestart?: boolean;

  /**
   * Adding to a running group with new host names restarts every node (stop, then start from the old master).
   * run only: the user agreed to that now.
   */
  @IsOptional()
  @IsBoolean()
  confirmFullRestart?: boolean;

  /**
   * run only: remove what an earlier node of a name being added left on the nodes (the plan's old_records, agreed),
   * with the dba password of each database in the plan's dba_password_needed (`dbaPasswords`). The passwords go only
   * into that request: never saved, and the log hides them (their key contains "pass").
   */
  @IsOptional()
  @IsBoolean()
  confirmOldRecordsRemoval?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => HaDbaPasswordDto)
  dbaPasswords?: HaDbaPasswordDto[];

  /**
   * plan only: the databases to look for tables without a primary key in
   * (HA does not replicate them). The server adds the login of each one the
   * user is logged in to now; never a saved login alone.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  checkDbNames?: string[];
}

/** A database's dba password (empty when dba has none), for removing an earlier node's records. */
export class HaDbaPasswordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  db: string;

  @IsString()
  @MaxLength(256)
  password: string;
}

/** POC: one job; offset is how much of the log the screen already has. */
export class HaAddNodesJobDto {
  @IsString()
  @IsNotEmpty()
  uuid: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number;
}

/** POC: undoes what an interrupted job (its script gone mid-way) changed; needs every node's login again. */
export class HaAddNodesRollbackDto {
  @IsString()
  @IsNotEmpty()
  uuid: string;

  @IsArray()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => HaNewNodeDto)
  newNodes: HaNewNodeDto[];

  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => HaSshNodeDto)
  existingNodes: HaSshNodeDto[];

  /**
   * Nodes of the job gone for good (the user confirmed): CMS does not log in to them and leaves their
   * undo lines, listed in the status as abandoned.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  abandonNodes?: string[];

  /**
   * Undo also over the files the job changed that were changed again after it (CMS changed_after_job); CMS keeps
   * each as <file>.changed.<tag> first. For this undo only.
   */
  @IsOptional()
  @IsBoolean()
  overwriteChanged?: boolean;

  /**
   * Leave out nodes whose name does not resolve on the CMS host, so it could not be checked that they are gone
   * (CMS abandon_node_unchecked): the user checked it elsewhere. For this undo only.
   */
  @IsOptional()
  @IsBoolean()
  confirmAbandonUnchecked?: boolean;
}
