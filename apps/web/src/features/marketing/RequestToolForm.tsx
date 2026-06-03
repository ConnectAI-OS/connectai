// Public "request the tools you use" form for the marketing page. Plain MUI
// controlled inputs (no react-hook-form/zod dep, matching LoginPage). Captures
// tool (required), url (optional), email (required), posts to POST /tool-requests,
// and shows a success state. No em dashes (CLAUDE.md).
import { useState, type FormEvent } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Alert from "@mui/material/Alert";
import Typography from "@mui/material/Typography";

import { createToolRequest } from "@/services/toolRequestApi";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function RequestToolForm() {
  const [tool, setTool] = useState("");
  const [url, setUrl] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const doSubmit = async () => {
    setError(null);
    if (!tool.trim()) {
      setError("Please enter the tool name.");
      return;
    }
    if (!EMAIL_RE.test(email.trim())) {
      setError("Please enter a valid email.");
      return;
    }
    setBusy(true);
    try {
      await createToolRequest({
        tool: tool.trim(),
        ...(url.trim() ? { url: url.trim() } : {}),
        email: email.trim(),
      });
      setDone(true);
    } catch {
      setError("Could not submit your request. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doSubmit();
  };

  if (done) {
    return (
      <Alert severity="success" role="status">
        Thanks. We will let you know when {tool.trim()} is supported.
      </Alert>
    );
  }

  return (
    <Box component="form" onSubmit={handleSubmit}>
      {error ? (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      ) : null}
      <Typography variant="body2" sx={{ mb: 2 }}>
        Using a tool we do not support yet? Tell us and we will prioritize it.
      </Typography>
      <Stack spacing={2}>
        <TextField
          label="Tool name"
          value={tool}
          onChange={(e) => setTool(e.target.value)}
          required
          fullWidth
          inputProps={{ maxLength: 200, "aria-label": "Tool name" }}
        />
        <TextField
          label="Tool URL (optional)"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          fullWidth
          inputProps={{ maxLength: 2048, "aria-label": "Tool URL" }}
        />
        <TextField
          label="Email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          fullWidth
          inputProps={{ maxLength: 320, "aria-label": "Email" }}
        />
        <Button type="submit" variant="contained" size="large" disabled={busy} fullWidth>
          {busy ? "Sending..." : "Request this tool"}
        </Button>
      </Stack>
    </Box>
  );
}
