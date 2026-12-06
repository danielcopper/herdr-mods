export const labelsOf = (list, terminal) => list.find((t) => t.address === terminal)?.labels ?? {};
