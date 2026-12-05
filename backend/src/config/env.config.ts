export function whatsappConfig() {
  return {
    version: process.env.WA_GRAPH_VERSION,
    phoneId: process.env.WA_PHONE_NUMBER_ID,
    token: process.env.WA_ACCESS_TOKEN
  };
}

export function adminCredentials() {
  return { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD };
}

export function serverConfig() {
  return { port: Number(process.env.PORT ?? 3001), host: process.env.HOST ?? "127.0.0.1" };
}
