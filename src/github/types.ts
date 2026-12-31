export interface PullRequest {
  number: number;
  url: string;
  state: "draft" | "open" | "merged" | "closed";
  additions: number;
  deletions: number;
  changedFiles: number;
  /** Null when GitHub gives no review decision, even if someone approved. */
  review: "approved" | "changesRequested" | "required" | null;
}
