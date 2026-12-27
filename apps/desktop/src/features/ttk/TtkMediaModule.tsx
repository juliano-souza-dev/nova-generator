import LegacyTtkApp from "./legacy/App";
import { formatForProjectType } from "./legacy/features/video-format";
import "./legacy/styles.css";

export default function TtkMediaModule({ projectId, projectType, onBack }: {
  projectId: string;
  /** "youtube_lesson" abre o mesmo editor em 16:9; resto, vertical. */
  projectType?: string;
  onBack: () => void;
}) {
  return <div className="ttk-module">
    <LegacyTtkApp embeddedProjectId={projectId} format={formatForProjectType(projectType)} onBack={onBack} />
  </div>;
}
