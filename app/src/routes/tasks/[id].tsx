import { Meta, Title } from "@solidjs/meta";
import { A, useLocation, useNavigate, useParams } from "@solidjs/router";
import { HttpStatusCode } from "@solidjs/start";
import { createResource, Show, Suspense } from "solid-js";
import { Stack } from "styled-system/jsx";
import { TaskListsWorkspace } from "~/components/tasks/TaskListsWorkspace";
import { Skeleton } from "~/components/ui/skeleton";
import { Text } from "~/components/ui/text";
import { fetchTask } from "~/services/tasks/tasks.queries";

export default function TaskRoute() {
  const params = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const listUrl = () => `/tasks${location.search}`;
  const [task] = createResource(() => params.id, (id) => fetchTask(id));

  return (
    <Suspense fallback={<Skeleton h="9" m="8" />}>
      <Show
        when={task.latest?.id === params.id && task.latest}
        keyed
        fallback={
          <Show when={task.state === "ready" && task.latest === null}>
            <HttpStatusCode code={404} />
            <Title>Task not found • Visual Notes</Title>
            <Stack p="6">
              <Text as="h1" fontSize="xl" fontWeight="semibold">
                Task not found
              </Text>
              <A href={listUrl()}>Back to tasks</A>
            </Stack>
          </Show>
        }
      >
        {(item) => (
          <>
            <Title>{item.title} • Tasks</Title>
            <Meta property="og:title" content={`${item.title} • Tasks`} />
            <TaskListsWorkspace
              linkedTask={item}
              onCloseTask={() => navigate(listUrl(), { replace: true })}
            />
          </>
        )}
      </Show>
    </Suspense>
  );
}
