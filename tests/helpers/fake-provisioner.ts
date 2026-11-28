// A stand-in for Postgres's side of making and deleting a mind (src/minds/pg-admin.ts): it keeps the roles and
// databases it was asked for, in memory, can be made to fail at any one operation, and writes down what it was
// asked in order. PGlite cannot create databases, so the orchestration is tested against this.
import type { MindConnection, MindProvisioner } from "../../src/minds/pg-admin";

export type Operation =
  | "createRole" | "createDatabase" | "addVector" | "closeDoor" | "migrate" | "seedSettings"
  | "databaseExists" | "dropDatabase" | "dropRole" | "backup";

export class FakeProvisioner implements MindProvisioner {
  calls: string[] = [];
  roles = new Set<string>();
  databases = new Set<string>();
  /** Fail this operation (once armed, until cleared). */
  failAt: Operation | null = null;
  /** Fail these as well, whatever failAt says. */
  alsoFail = new Set<Operation>();
  /** What a failure says; the test puts a secret in it to see that it is taken out. */
  failureText = "boom";
  dumpAvailable = true;
  /** Held until released: lets a test see a job while it is running. */
  gate: Promise<void> | null = null;
  lastPassword = "";
  backups: Array<{ connection: MindConnection; file: string }> = [];
  migrateTotal = 1;

  private maybeFail(op: Operation): void {
    this.calls.push(op);
    if (this.failAt === op || this.alsoFail.has(op)) throw new Error(this.failureText);
  }

  async createRole(role: string, password: string): Promise<void> {
    await this.gate;
    this.maybeFail("createRole");
    if (this.roles.has(role)) throw new Error(`role "${role}" already exists`);
    this.roles.add(role);
    this.lastPassword = password;
  }

  async roleExists(role: string): Promise<boolean> {
    return this.roles.has(role);
  }

  async setRolePassword(role: string, password: string): Promise<void> {
    this.calls.push("setRolePassword");
    if (!this.roles.has(role)) throw new Error(`role "${role}" does not exist`);
    this.lastPassword = password;
  }

  async createDatabase(database: string, owner: string): Promise<void> {
    this.maybeFail("createDatabase");
    if (this.databases.has(database)) throw new Error(`database "${database}" already exists`);
    if (!this.roles.has(owner)) throw new Error(`role "${owner}" does not exist`);
    this.databases.add(database);
  }

  async addVector(_database: string): Promise<void> {
    this.maybeFail("addVector");
  }

  async closeDoor(_database: string): Promise<void> {
    this.maybeFail("closeDoor");
  }

  async migrate(_connection: MindConnection, onApplied: (file: string) => void) {
    this.maybeFail("migrate");
    for (let i = 0; i < this.migrateTotal; i++) onApplied(`000${i + 1}_file.sql`);
    return { total: this.migrateTotal, applied: this.migrateTotal };
  }

  async seedSettings(_connection: MindConnection): Promise<void> {
    this.maybeFail("seedSettings");
  }

  async databaseExists(database: string): Promise<boolean> {
    this.maybeFail("databaseExists");
    return this.databases.has(database);
  }

  async dropDatabase(database: string): Promise<void> {
    this.maybeFail("dropDatabase");
    this.databases.delete(database);
  }

  async dropRole(role: string): Promise<void> {
    this.maybeFail("dropRole");
    this.roles.delete(role);
  }

  async backupAvailable(): Promise<boolean> {
    return this.dumpAvailable;
  }

  async backup(connection: MindConnection, file: string): Promise<void> {
    this.maybeFail("backup");
    this.backups.push({ connection, file });
  }
}
