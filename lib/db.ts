import { normalizeApplicationStatus } from "./schema";
import Dexie, { type EntityTable } from "dexie";
import type { AnswerMemory, Application, ApplicationActivity, ApplicationAttempt, WorkflowState } from "./schema";

export class JobTrackerDb extends Dexie {
  applications!: EntityTable<Application, "id">;
  answerMemory!: EntityTable<AnswerMemory, "id">;
  activities!: EntityTable<ApplicationActivity, "id">;
  attempts!: EntityTable<ApplicationAttempt, "id">;
  workflow!: EntityTable<WorkflowState, "key">;

  constructor(name = "jobAutofillTracker") {
    super(name);
    this.version(1).stores({
      applications: "++id, dateApplied, status, company, role, nextActionDate",
      answerMemory: "++id, questionHash, lastUsed"
    });
    this.version(2).stores({
      activities: "++id, applicationId, &operationId, &sourceKey, occurredAt",
      attempts: "++id, applicationId, &operationId, state",
      workflow: "key"
    }).upgrade(async (tx) => {
      await tx.table("applications").toCollection().modify((row: Application) => {
        row.revision = 0;
      });
    });
    this.version(3).stores({}).upgrade(async (tx) => {
      await tx.table("applications").toCollection().modify((row) => {
        row.status = normalizeApplicationStatus(row.status);
        row.interviewRound ??= 0;
      });
    });
  }
}

export const db = new JobTrackerDb();
