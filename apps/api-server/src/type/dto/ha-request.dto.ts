import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsInt, IsIP, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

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

/**
 * POC (HA slave add, run on the master): ssh connection check from this host
 * (the master) to the new slave or a replica (CMS ha_task, action check_ssh). The
 * password goes only into the request with the host key the user
 * confirmed; it is not saved, and the log hides it (its key contains "pass").
 */
export class HaSshCheckDto {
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

/** POC (HA node add): a host name and the IPv4 address the nodes are to find for it (cubrid_hosts.conf). */
export class HaHostsEntryDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsIP('4')
  ip: string;
}

/**
 * POC (HA node add, CMS ha_task job add_nodes): new slaves and replicas for this
 * host's HA group in one job. `plan` checks every node and returns what run
 * would do, changing nothing; `run` does it. A single (non-HA) host is first
 * promoted to an HA master with `dbNames`. The restart confirmations go only
 * with run (the ones the plan asked for).
 */
export class HaAddNodesDto {
  @IsIn(['plan', 'run'])
  action: 'plan' | 'run';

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
  confirmMasterRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  confirmOtherDbRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  confirmNewNodeDbRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  rollbackConvert?: boolean;

  @IsOptional()
  @IsBoolean()
  startHa?: boolean;

  /**
   * How the nodes find each other's addresses by host name: cubrid_hosts (the job writes
   * cubrid_hosts.conf on every node; CMS's default) or os_hosts (the OS: /etc/hosts or DNS, set up by the user).
   */
  @IsOptional()
  @IsIn(['cubrid_hosts', 'os_hosts'])
  nameResolution?: 'cubrid_hosts' | 'os_hosts';

  /** The addresses the user gave or corrected in the plan's host name table. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(256)
  @ValidateNested({ each: true })
  @Type(() => HaHostsEntryDto)
  hostsEntries?: HaHostsEntryDto[];

  /**
   * Adding to a running group with new host names restarts every node (stop, then start from the old master).
   * run only: the user agreed to that now (confirmFullRestart), or the job leaves it to the user (restartLater,
   * which also goes with the plan so its steps match the run).
   */
  @IsOptional()
  @IsBoolean()
  confirmFullRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  restartLater?: boolean;

  /** On a failure or cancel the run undoes what it changed (off: it stops there and reports); the plan says what that does. */
  @IsOptional()
  @IsBoolean()
  autoRollback?: boolean;

  /** run only: take over the HA group lock that ended jobs left on nodes (the plan's stale_locks, agreed). */
  @IsOptional()
  @IsBoolean()
  clearStaleLocks?: boolean;

  /**
   * run only: take over the HA group lock of a job whose host no longer answers (the plan's stale_locks with
   * status owner_unreachable, agreed). CMS tries that host again first and takes nothing while it answers.
   */
  @IsOptional()
  @IsBoolean()
  takeOverLostOwner?: boolean;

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
   * Take over the HA group lock of a job whose host no longer answers, agreed again for this undo (CMS does not
   * keep a run's agreement for its rollback).
   */
  @IsOptional()
  @IsBoolean()
  takeOverLostOwner?: boolean;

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

/** POC: deletes the old database folders a successful job moved aside on the new nodes; needs their logins again. */
export class HaAddNodesCleanupDto {
  @IsString()
  @IsNotEmpty()
  uuid: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(32)
  @ValidateNested({ each: true })
  @Type(() => HaNewNodeDto)
  newNodes: HaNewNodeDto[];
}

/** POC (HA settings apply): a key the editor changed, on a node, in a file. */
export class HaChangedKeyDto {
  @IsString()
  @IsNotEmpty()
  host: string;

  @IsString()
  @IsNotEmpty()
  file: string;

  @IsString()
  @IsNotEmpty()
  key: string;
}

/**
 * POC (HA settings apply, CMS ha_apply_config): applies the HA settings saved on a running group. `plan`
 * reads every node and says, key by key, whether a reload, a node restart or a full restart is needed (or
 * refuses); `run` does it. With restartLater (with the plan too) the run does only the reloads, which stop
 * nothing, and records the restarts for the user (restart_pending); the next plan finds them again.
 */
export class HaApplyConfigDto {
  @IsIn(['plan', 'run'])
  action: 'plan' | 'run';

  /** Every other node of the group. */
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => HaSshNodeDto)
  existingNodes: HaSshNodeDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  dbNames?: string[];

  /** The keys the editor changed this time; CMS also finds the ones the running processes differ in. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(512)
  @ValidateNested({ each: true })
  @Type(() => HaChangedKeyDto)
  changedKeys?: HaChangedKeyDto[];

  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(99999)
  masterActiveIdleSec?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99999)
  replVerifySec?: number;

  /** run only: the restarts the plan asked to agree to (confirm_required). */
  @IsOptional()
  @IsBoolean()
  confirmNodeRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  confirmFullRestart?: boolean;

  @IsOptional()
  @IsBoolean()
  restartLater?: boolean;

  /** On a failure or cancel the run undoes what it changed (off: it stops there and reports); the plan says what that does. */
  @IsOptional()
  @IsBoolean()
  autoRollback?: boolean;

  /** run only: take over the HA group lock that ended jobs left on nodes (the plan's stale_locks, agreed). */
  @IsOptional()
  @IsBoolean()
  clearStaleLocks?: boolean;

  /** run only: take over the HA group lock of a job whose host no longer answers (stale_locks owner_unreachable, agreed). */
  @IsOptional()
  @IsBoolean()
  takeOverLostOwner?: boolean;

  /**
   * run only: the plan the user saw (its uuid); CMS refuses the run (plan_changed) when the nodes to restart now
   * differ from that plan's.
   */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{1,64}$/)
  planUuid?: string;
}

/** POC (HA settings apply): undoes what a stopped apply changed; needs the other nodes' logins again. */
export class HaApplyConfigRollbackDto {
  @IsString()
  @IsNotEmpty()
  uuid: string;

  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => HaSshNodeDto)
  existingNodes: HaSshNodeDto[];

  /** Nodes of the job gone for good (the user confirmed): CMS does not log in to them and leaves their undo lines. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  abandonNodes?: string[];

  /** Take over a lost host's HA group lock, agreed again for this undo (CMS does not keep the run's agreement for it). */
  @IsOptional()
  @IsBoolean()
  takeOverLostOwner?: boolean;

  /** Undo also over the files changed again after the job (CMS changed_after_job), for this undo only. */
  @IsOptional()
  @IsBoolean()
  overwriteChanged?: boolean;

  /** Leave out nodes whose name does not resolve on the CMS host (CMS abandon_node_unchecked): checked elsewhere, for this undo only. */
  @IsOptional()
  @IsBoolean()
  confirmAbandonUnchecked?: boolean;
}
