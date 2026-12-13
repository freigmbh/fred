// GitLab numbers projects from 1; the first project of a fresh GitLab CE 19.5.3 got ID 1. These IDs therefore never
// belong to a project of the local GitLab.
export const syntheticProjectIds = { captured: "0", sample: "-1" } as const;
