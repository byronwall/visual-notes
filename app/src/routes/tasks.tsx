import { Meta, Title } from "@solidjs/meta";
import { Container } from "styled-system/jsx";
import type { JSX } from "solid-js";

const TasksPage = (props: { children: JSX.Element }) => {
  return (
    <Container
      py={{ base: "1", lg: "3" }}
      px="4"
      maxW="7xl"
      // The app bar sits above this page below md.
      h={{ base: "calc(100dvh - 3rem)", md: "100dvh" }}
      minH="0"
      display="flex"
      flexDirection="column"
      overflow="hidden"
    >
      <Title>Tasks • Visual Notes</Title>
      <Meta property="og:title" content="Tasks • Visual Notes" />
      <Meta
        name="description"
        content="Manage named task lists with hierarchy, status, and due dates."
      />
      {props.children}
    </Container>
  );
};

export default TasksPage;
