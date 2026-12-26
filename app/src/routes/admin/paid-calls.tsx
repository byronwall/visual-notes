import { Title } from "@solidjs/meta";
import { Suspense } from "solid-js";
import { Box, Container, Stack } from "styled-system/jsx";
import { PaidCallsTable } from "~/components/admin/PaidCallsTable";
import { Text } from "~/components/ui/text";

export default function AdminPaidCallsRoute() {
  return (
    <Box as="main" minH="100vh" bg="bg.default">
      <Title>Paid calls • Visual Notes</Title>
      <Container py="4" px="4" maxW="960px">
        <Stack gap="4">
          <Stack gap="1">
            <Text fontSize="2xl" fontWeight="semibold">
              Paid calls
            </Text>
            <Text color="fg.muted" fontSize="sm">
              The last 100 paid model calls, newest first: cleanup,
              transcription and embeddings.
            </Text>
          </Stack>
          <Suspense
            fallback={
              <Text px="3" py="4" fontSize="sm" color="fg.muted">
                Loading paid calls…
              </Text>
            }
          >
            <PaidCallsTable />
          </Suspense>
        </Stack>
      </Container>
    </Box>
  );
}
