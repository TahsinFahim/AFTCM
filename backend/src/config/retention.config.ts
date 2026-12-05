export const day = 86_400_000;
export const pendingTimeout = 5 * 60_000;
export const cutoff = () => new Date(Date.now() - 20 * day);
export const mediaRetention = 7 * day;
