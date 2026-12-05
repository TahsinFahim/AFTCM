import { Injectable, BadGatewayException, NotFoundException } from '@nestjs/common';
import type { WhatsAppMediaMetadata } from './interfaces/whatsapp-api.interface.js';

type GraphConfig = { version: string; phoneId: string; token: string };

@Injectable()
export class WhatsAppClient {
  upload(config: GraphConfig, body: FormData) {
    return this.post(config, "media", body, 10_000);
  }

  send(config: GraphConfig, payload: object) {
    return this.post(config, "messages", JSON.stringify(payload), 15_000);
  }

  async download(config: GraphConfig, id: string, range: string | undefined, signal: AbortSignal) {
    const headers: Record<string, string> = { Authorization: "Bearer " + config.token };
    const metadataUrl = new URL("https://graph.facebook.com/" + config.version + "/" + encodeURIComponent(id));
    metadataUrl.searchParams.set("phone_number_id", config.phoneId);
    const metadata = await fetch(metadataUrl, { headers, signal, redirect: "error" });
    if (metadata.status === 404) throw new NotFoundException('Media unavailable.');
    if (!metadata.ok) throw new BadGatewayException('Could not load media.');
    const { url, mime_type: mimeType } = await metadata.json() as WhatsAppMediaMetadata;
    const downloadUrl = new URL(url);
    if (downloadUrl.origin !== 'https://lookaside.fbsbx.com' || downloadUrl.username || downloadUrl.password) {
      throw new BadGatewayException('Invalid media download URL.');
    }
    if (range && /^bytes=(?:\d+-\d*|-\d+)$/.test(range)) headers.Range = range;
    const file = await fetch(downloadUrl, { headers, signal, redirect: "error" });
    return { file, mimeType };
  }

  private post(config: GraphConfig, resource: string, body: FormData | string, timeout: number) {
    const url = "https://graph.facebook.com/" + config.version + "/" + config.phoneId + "/" + resource;
    return fetch(url, {
      method: "POST", signal: AbortSignal.timeout(timeout), body,
      headers: { Authorization: "Bearer " + config.token, ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}) }
    });
  }
}
