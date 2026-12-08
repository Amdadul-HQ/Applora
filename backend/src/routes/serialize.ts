import type { Application, Job, UserJob } from "../db/schema.js";
import { formatSalary } from "../lib/salary.js";

export function jobSummary(job: Job) {
  return {
    id: job.id,
    source: job.source,
    title: job.title,
    company: job.company,
    location: job.location,
    remote: job.remote,
    salary: formatSalary(job.salaryMin, job.salaryMax, job.salaryCurrency, job.salaryPeriod) ?? job.salaryText,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryCurrency: job.salaryCurrency,
    salaryPeriod: job.salaryPeriod,
    salaryEstimated: job.salaryEstimated,
    via: job.via,
    url: job.url,
    applyUrl: job.applyUrl,
    applyEmail: job.applyEmail,
    postedAt: job.postedAt,
    deadline: job.deadline,
  };
}

export function userJobRow(uj: UserJob, job: Job, application?: Pick<Application, "id" | "status"> | null) {
  return {
    id: uj.id,
    status: uj.status,
    roleId: uj.roleId,
    matchScore: uj.matchScore,
    matchReasons: uj.matchReasons,
    createdAt: uj.createdAt,
    job: jobSummary(job),
    application: application?.id ? { id: application.id, status: application.status } : null,
  };
}
