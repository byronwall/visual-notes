import { useAction, useNavigate } from "@solidjs/router";
import { useToasts } from "~/components/Toast";
import { useAudioRecorder } from "~/features/audio-recorder/useAudioRecorder";
import { createDoc } from "~/services/docs.service";

const titleFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** Create a new note and start recording into it from a single tap. */
export function useStartVoiceNote() {
  const recorder = useAudioRecorder();
  const create = useAction(createDoc);
  const navigate = useNavigate();
  const toasts = useToasts();

  return async () => {
    if (recorder.status() !== "idle") {
      const current = recorder.docId();
      if (current) navigate(`/docs/${current}`);
      return;
    }
    const title = `Voice note · ${titleFormat.format(new Date())}`;
    let createdId: string | null = null;
    const docId = await recorder.start(async () => {
      const created = await create({
        title,
        html: `<h1>${title}</h1><p></p>`,
      });
      console.info("[voice-note] created", created.id);
      createdId = created.id;
      return created.id;
    });
    // The note exists even if recording failed after it was created; its
    // audio strip shows the error there.
    if (docId ?? createdId) {
      navigate(`/docs/${docId ?? createdId}`);
      return;
    }
    // No note is open to show the error, so say it here.
    toasts.show({
      type: "error",
      title: "Could not start the voice note",
      message: recorder.lastError() ?? "Could not start recording",
    });
  };
}
