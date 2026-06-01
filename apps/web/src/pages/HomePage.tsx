import Container from "@mui/material/Container";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";

// Importing the generated client proves it resolves (the `@/services/generated/
// api-client` path + the `@/` alias both work and typecheck). We keep the use
// type-level so HomePage stays a pure placeholder: `getHealth` is referenced as
// a typed value, exercising the WP5 stub without firing a network request.
import { getHealth } from "@/services/generated/api-client";

const healthProbe: typeof getHealth = getHealth;
void healthProbe;

export default function HomePage() {
  return (
    <Container maxWidth="md" sx={{ py: 10 }}>
      {/* Tailwind utility classes (rounded corner, border, padding, and the
          mirrored forest-faint background) prove the Tailwind substrate paints
          alongside the MUI theme. */}
      <Box className="rounded-xl border border-forest/20 bg-forest-faint p-8">
        <Typography variant="h1" color="primary" gutterBottom>
          CoBrain
        </Typography>
        <Typography variant="body1" color="text.secondary">
          The self-improving company OS. This SPA substrate paints from both the
          lifted MUI theme (typography + forest accent) and Tailwind v4 utilities
          drawn from the same palette.
        </Typography>
      </Box>
    </Container>
  );
}
