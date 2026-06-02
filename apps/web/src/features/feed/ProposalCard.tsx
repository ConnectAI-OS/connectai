/**
 * ProposalCard (M5b): a PENDING drafted action with one-tap approve / edit /
 * reject.
 *
 * The founder-at-the-edge gate: nothing mutating happens without this explicit
 * approval. Three controls wired to the UNCHANGED F7 route
 * POST /proposals/:id/decision via decideProposal:
 *   - Approve: { decision: 'APPROVE' } (one tap -> the real act path runs once).
 *   - Edit:    open the editable derived draft fields -> { decision: 'EDIT',
 *              editedPayload } (the connector acts on the edited derived reply).
 *   - Reject:  { decision: 'REJECT' } (terminal, no execution).
 *
 * On success it shows the returned `state` + a "logged" confirmation (the
 * ledgerEntryId proves a hash-chained ActionLedgerEntry was written). Controls
 * are disabled while in flight; the feed re-fetches after a decision.
 *
 * UI/agent parity: approve/edit/reject = the same F7 decision route the loop can
 * also drive.
 *
 * PRIVACY (database.md section 4): the rendered draft is a DERIVED summary + the
 * editable derived fields (subject/body of the composed reply), NEVER a raw
 * provider body. The recipient is server-resolved (the owner's own mailbox) and
 * is NOT shown or editable here. The ledger stores a redacted sentinel.
 *
 * No em dashes (CLAUDE.md).
 */

import { useState } from "react";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import TextField from "@mui/material/TextField";
import Alert from "@mui/material/Alert";

import { ApiError } from "@/services/api";
import { decideProposal } from "@/services/generated/api-client";
import type {
  Proposals,
  ProposalDecision,
} from "@/services/generated/api-types";
import { palette } from "@/theme";

type Proposal = Proposals["proposals"][number];

interface EditableDraft {
  subject?: string;
  body?: string;
}

function asEditableDraft(value: unknown): EditableDraft {
  if (!value || typeof value !== "object") return {};
  const v = value as Record<string, unknown>;
  return {
    subject: typeof v["subject"] === "string" ? v["subject"] : "",
    body: typeof v["body"] === "string" ? v["body"] : "",
  };
}

export default function ProposalCard({
  proposal,
  onDecided,
  onError,
}: {
  proposal: Proposal;
  /** Re-fetch the feed after a decision. */
  onDecided: () => void;
  /** Surface an ApiError as a toast. */
  onError: (message: string) => void;
}) {
  const initial = asEditableDraft(proposal.editableDraft);
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(initial.subject ?? "");
  const [body, setBody] = useState(initial.body ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProposalDecision | null>(null);

  const canEdit = proposal.actionType === "draft_and_send_email";

  const decide = async (
    decision: "APPROVE" | "EDIT" | "REJECT",
  ): Promise<void> => {
    setBusy(true);
    try {
      const editedPayload =
        decision === "EDIT" ? { subject, body } : undefined;
      const res = await decideProposal(
        { id: proposal.id },
        { decision, ...(editedPayload ? { editedPayload } : {}) },
      );
      setResult(res);
      // Show the outcome (state + ledger confirmation) IN PLACE first, then
      // refresh the rest of the feed after a short beat so the founder reads the
      // confirmation rather than the card vanishing under them.
      window.setTimeout(() => onDecided(), 2500);
    } catch (err) {
      onError(
        err instanceof ApiError
          ? err.message
          : "Could not record your decision. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  // After a decision the card shows its outcome (state + ledger confirmation)
  // until the feed re-fetch removes it from the PENDING stream.
  if (result) {
    return (
      <Paper sx={{ p: 3 }} data-testid={`proposal-${proposal.id}`}>
        <Alert
          severity={result.state === "REJECTED" ? "info" : "success"}
          data-testid={`proposal-result-${proposal.id}`}
        >
          {result.state === "REJECTED"
            ? "Rejected. Nothing was sent."
            : `Done. State: ${result.state}.`}
          {result.ledgerEntryId ? (
            <Box
              component="span"
              sx={{ display: "block", mt: 0.5, fontSize: 13 }}
              data-testid={`proposal-ledger-${proposal.id}`}
            >
              Logged to the action ledger (entry {result.ledgerEntryId}).
            </Box>
          ) : null}
        </Alert>
      </Paper>
    );
  }

  return (
    <Paper sx={{ p: 3 }} data-testid={`proposal-${proposal.id}`}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
        <Chip
          size="small"
          label="Drafted action"
          sx={{
            bgcolor: palette.accentAlt.faint,
            color: palette.accentAlt.main,
            fontWeight: 600,
            borderRadius: 1,
          }}
        />
        <Chip
          size="small"
          variant="outlined"
          label={proposal.actionType}
          sx={{ color: palette.text.secondary, borderRadius: 1 }}
        />
      </Stack>

      <Typography variant="body1" sx={{ color: palette.text.primary, mb: 2 }}>
        {proposal.draftSummary}
      </Typography>

      {editing && canEdit ? (
        <Stack spacing={2} sx={{ mb: 2 }}>
          <TextField
            label="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            fullWidth
            size="small"
            inputProps={{ "data-testid": `proposal-edit-subject-${proposal.id}` }}
          />
          <TextField
            label="Message"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            fullWidth
            multiline
            minRows={3}
            size="small"
            inputProps={{ "data-testid": `proposal-edit-body-${proposal.id}` }}
          />
        </Stack>
      ) : null}

      <Stack direction="row" spacing={1}>
        {editing ? (
          <>
            <Button
              variant="contained"
              size="small"
              disabled={busy}
              onClick={() => void decide("EDIT")}
              data-testid={`proposal-save-edit-${proposal.id}`}
            >
              {busy ? "Saving..." : "Save and approve"}
            </Button>
            <Button
              variant="text"
              size="small"
              disabled={busy}
              onClick={() => setEditing(false)}
              sx={{ color: palette.text.tertiary }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="contained"
              size="small"
              disabled={busy}
              onClick={() => void decide("APPROVE")}
              data-testid={`proposal-approve-${proposal.id}`}
            >
              {busy ? "Working..." : "Approve"}
            </Button>
            {canEdit ? (
              <Button
                variant="outlined"
                size="small"
                disabled={busy}
                onClick={() => setEditing(true)}
                data-testid={`proposal-edit-${proposal.id}`}
              >
                Edit
              </Button>
            ) : null}
            <Button
              variant="text"
              size="small"
              disabled={busy}
              onClick={() => void decide("REJECT")}
              sx={{ color: palette.status.alert }}
              data-testid={`proposal-reject-${proposal.id}`}
            >
              Reject
            </Button>
          </>
        )}
      </Stack>
    </Paper>
  );
}
