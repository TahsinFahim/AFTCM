export interface ReportSummary {
  summary: { incoming: number; outgoing: number; delivered: number; failed: number };
  staff: { id: string; name: string; email: string; replies: number }[];
}
