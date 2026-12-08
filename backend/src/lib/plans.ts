export type PlanId = "free" | "pro";

export type PlanLimits = {
  roles: number;
  resumes: number;
  applicationsPerMonth: number;
  researchPerMonth: number;
  searchesPerDay: number;
  autoApply: boolean;
  aiEmails: boolean;
};

export const PLANS: Record<PlanId, { name: string; priceMonthly: number; limits: PlanLimits }> = {
  free: {
    name: "Free",
    priceMonthly: 0,
    limits: {
      roles: 2,
      resumes: 3,
      applicationsPerMonth: 15,
      researchPerMonth: 0,
      searchesPerDay: 5,
      autoApply: false,
      aiEmails: false,
    },
  },
  pro: {
    name: "Pro",
    priceMonthly: 19,
    limits: {
      roles: 20,
      resumes: 25,
      applicationsPerMonth: 500,
      researchPerMonth: 40,
      searchesPerDay: 50,
      autoApply: true,
      aiEmails: true,
    },
  },
};

export const limitsFor = (plan: PlanId) => PLANS[plan].limits;

export function startOfMonth(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function startOfDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
