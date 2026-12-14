import { useEffect, useRef, useState } from "react";
import type { MediaAsset, Project } from "../../shared/types";
import type { TranscriptionProgress, TranscriptResult, CueTranslation } from "../../services/desktop-api";
import { desktopApi } from "../../services/desktop-api";
import { downloadExternalTranslationPackage } from "../../../../media/translationPackage";

type TranscriptionContext = {
  clipId: string;
  timelineStartMs: number;
  sourceStartMs: number;
  sourceEndMs: number;
};

export function useTranscription(project: Project | null, assets: MediaAsset[]) {
  const [transcriptionAssetId, setTranscriptionAssetId] = useState("");
  const [transcriptionContext, setTranscriptionContext] = useState<TranscriptionContext | null>(null);
  const [transcriptionLanguage, setTranscriptionLanguage] = useState("");
  const [transcriptionModel, setTranscriptionModel] = useState("tiny");
  const [transcriptionBusy, setTranscriptionBusy] = useState(false);
  const [transcriptionProgress, setTranscriptionProgress] = useState<TranscriptionProgress | null>(null);
  const [transcriptionMessage, setTranscriptionMessage] = useState("");
  const [transcriptionResult, setTranscriptionResult] = useState<TranscriptResult | null>(null);
  const [transcriptionTranslations, setTranscriptionTranslations] = useState<CueTranslation[]>([]);
  const [alignmentBusy, setAlignmentBusy] = useState(false);
  const [externalSourceHash, setExternalSourceHash] = useState("");
  const [externalPackageBusy, setExternalPackageBusy] = useState(false);
  const [transcriptionInserted, setTranscriptionInserted] = useState(false);
  // Latest-value refs: async jobs (alignment, translation import) must merge
  // their result into whatever the user edited while the job was running,
  // never into the stale snapshot captured when the job started.
  const resultRef = useRef<TranscriptResult | null>(null);
  const translationsRef = useRef<CueTranslation[]>([]);
  const contextRef = useRef<TranscriptionContext | null>(null);
  const insertedRef = useRef(false);
  useEffect(() => { resultRef.current = transcriptionResult; }, [transcriptionResult]);
  useEffect(() => { translationsRef.current = transcriptionTranslations; }, [transcriptionTranslations]);
  useEffect(() => { contextRef.current = transcriptionContext; }, [transcriptionContext]);
  useEffect(() => { insertedRef.current = transcriptionInserted; }, [transcriptionInserted]);

  useEffect(() => {
    if (!assets.some(asset => asset.id === transcriptionAssetId && (asset.kind === "video" || asset.kind === "audio"))) {
      setTranscriptionAssetId(assets.find(asset => asset.kind === "video" || asset.kind === "audio")?.id ?? "");
    }
  }, [assets, transcriptionAssetId]);


  function openTranscriptionForClip(assetId: string | undefined, context: TranscriptionContext | null) {
    setTranscriptionAssetId(assetId ?? "");
    setTranscriptionContext(context);
    setTranscriptionResult(null);
    setTranscriptionTranslations([]);
    setExternalSourceHash("");
    setTranscriptionInserted(false);
    setTranscriptionMessage("");
  }

  function loadExistingTranscript(
    result: TranscriptResult,
    context: TranscriptionContext,
    translations: CueTranslation[],
    assetId?: string,
  ) {
    if (assetId) setTranscriptionAssetId(assetId);
    setTranscriptionContext(context);
    setTranscriptionResult(result);
    setTranscriptionTranslations(translations);
    setTranscriptionInserted(true);
    setExternalSourceHash("");
    setTranscriptionMessage("Transcrição existente carregada da timeline. Você pode importar uma tradução externa ou alinhar as palavras sem reprocessar o áudio e sem inserir outra cópia.");
  }

  async function transcribeSelectedMedia() {
    if (!project || !transcriptionAssetId || transcriptionBusy) return;
    setTranscriptionBusy(true);
    setTranscriptionResult(null);
    setTranscriptionTranslations([]);
    setExternalSourceHash("");
    setTranscriptionInserted(false);
    setTranscriptionMessage("");
    setTranscriptionProgress(null);
    try {
      const result = await desktopApi.transcribeMedia(
        project.id,
        transcriptionAssetId,
        transcriptionLanguage,
        transcriptionModel,
        transcriptionContext?.sourceStartMs,
        transcriptionContext?.sourceEndMs
      );
      const scopedCues = transcriptionContext
        ? result.cues.filter(cue => cue.endMs > transcriptionContext.sourceStartMs && cue.startMs < transcriptionContext.sourceEndMs)
        : result.cues;
      setTranscriptionResult({ ...result, cues: scopedCues });
      setTranscriptionMessage(
        scopedCues.length + " trechos reconhecidos para o clipe selecionado. Revise o texto antes de inserir na timeline."
      );
      setTranscriptionProgress({
        projectId: project.id,
        stage: "completed",
        percent: 100,
        completedChunks: 1,
        totalChunks: 1,
        message: "Transcrição concluída"
      });
    } catch (error) {
      setTranscriptionMessage("Falha na transcrição: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      setTranscriptionBusy(false);
    }
  }




  function publishTranscriptionUpdate(
    result: TranscriptResult,
    translations: CueTranslation[],
    base?: { result: TranscriptResult; translations: CueTranslation[] },
    // Async jobs publish against the context/inserted state captured when
    // they started, even if the user switched clips while they ran.
    job?: { context: TranscriptionContext; inserted: boolean },
  ) {
    const context = job?.context ?? contextRef.current;
    const inserted = job?.inserted ?? insertedRef.current;
    if (!inserted || !context) return;
    window.dispatchEvent(new CustomEvent("framelab:transcription-update", {
      detail: {
        projectId: project?.id,
        result,
        context,
        translations: translations.map(item => ({ id: item.id, text: item.translation })),
        // Snapshot from when the async job started. The editor compares it
        // with the current captions and preserves fields edited meanwhile.
        baseResult: base?.result,
        baseTranslations: base?.translations.map(item => ({ id: item.id, text: item.translation })),
      },
    }));
  }

  function updateTranscriptionCue(cueId: string, text: string) {
    const nextResult = transcriptionResult ? {
      ...transcriptionResult,
      cues: transcriptionResult.cues.map(cue => cue.id === cueId ? { ...cue, text, words: [] } : cue),
    } : null;
    const nextTranslations = transcriptionTranslations.filter(item => item.id !== cueId);
    setTranscriptionResult(nextResult);
    setTranscriptionTranslations(nextTranslations);
    if (nextResult && transcriptionResult) {
      publishTranscriptionUpdate(nextResult, nextTranslations, {
        result: transcriptionResult,
        translations: transcriptionTranslations,
      });
    }
    setExternalSourceHash("");
  }

  async function downloadExternalPackage() {
    if (!project || !transcriptionContext || !transcriptionResult || externalPackageBusy) return;
    setExternalPackageBusy(true);
    try {
      const pkg = await desktopApi.prepareClipExternalTranslationPackage(project.id, transcriptionContext.clipId, transcriptionResult.cues);
      const content = pkg.files["entrada-editorial.txt"] ?? "";
      const hash = content.match(/^SOURCE_HASH:\s*(.+)$/m)?.[1]?.trim() ?? "";
      if (!hash) throw new Error("O pacote não retornou o identificador da transcrição.");
      const saved = await downloadExternalTranslationPackage(pkg);
      if (saved) {
        setExternalSourceHash(hash);
        setTranscriptionMessage("TXT editorial salvo. Envie-o à IA externa e importe o JSON correspondente.");
      }
    } catch (error) {
      setTranscriptionMessage("Não foi possível preparar o TXT: " + (error instanceof Error ? error.message : String(error)));
    } finally { setExternalPackageBusy(false); }
  }

  async function importExternalTranslation(file?: File) {
    if (!file || !transcriptionResult) return;
    const baseResult = transcriptionResult;
    const baseTranslations = transcriptionTranslations;
    const jobContext = transcriptionContext;
    const jobInserted = transcriptionInserted;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed?.contract !== "nova-generator-external-editorial-output/1.0") throw new Error("O JSON não corresponde ao contrato editorial esperado.");
      if (!externalSourceHash || parsed.source_hash !== externalSourceHash) throw new Error("Este JSON não corresponde ao TXT exportado para esta transcrição.");
      if (parsed.predictions?.word_translations !== false || parsed.predictions?.semantic_units !== false) throw new Error("As predições do JSON não correspondem ao TXT exportado.");
      if (!Array.isArray(parsed.cues) || parsed.cues.length !== baseResult.cues.length) throw new Error("O JSON precisa conter exatamente uma tradução para cada trecho.");
      const byNumber = new Map<number, any>();
      for (const item of parsed.cues) {
        const id = Number(item?.id);
        if (!Number.isInteger(id) || id < 1 || byNumber.has(id)) throw new Error("O JSON contém números de trecho inválidos ou duplicados.");
        byNumber.set(id, item);
      }
      const translated = baseResult.cues.map((cue, index) => {
        const item = byNumber.get(index + 1);
        if (!item || String(item.en ?? "").trim() !== cue.text.trim()) throw new Error("O texto original do trecho " + (index + 1) + " foi alterado ou não corresponde à transcrição.");
        const text = String(item.pt ?? "").trim();
        if (!text) throw new Error("A tradução do trecho " + (index + 1) + " está vazia.");
        return { id: cue.id, translation: text };
      });
      // Merge by cue id into the latest state: cues whose text was edited
      // while the file was being read keep their local text and do not
      // receive a translation made for the old wording.
      const latestResult = resultRef.current ?? baseResult;
      const baseTextById = new Map(baseResult.cues.map(cue => [cue.id, cue.text]));
      const applicable = translated.filter(item => {
        const latestCue = latestResult.cues.find(cue => cue.id === item.id);
        return latestCue && latestCue.text === baseTextById.get(item.id);
      });
      const mergedTranslations = [
        ...translationsRef.current.filter(item => !applicable.some(next => next.id === item.id)),
        ...applicable,
      ];
      setTranscriptionTranslations(mergedTranslations);
      publishTranscriptionUpdate(latestResult, mergedTranslations, { result: baseResult, translations: baseTranslations },
        jobContext ? { context: jobContext, inserted: jobInserted } : undefined);
      const skipped = translated.length - applicable.length;
      setTranscriptionMessage(applicable.length + " traduções importadas e associadas a esta transcrição."
        + (skipped ? " " + skipped + " trecho(s) editado(s) durante a importação mantiveram o texto local sem tradução." : ""));
    } catch (error) {
      setTranscriptionMessage("Falha ao importar JSON: " + (error instanceof Error ? error.message : String(error)));
    }
  }

  async function alignTranscriptionWords() {
    if (!project || !transcriptionResult || !transcriptionContext || alignmentBusy) return;
    const language = transcriptionResult.language || transcriptionLanguage;
    if (!language) {
      setTranscriptionMessage("Informe o idioma da fala antes de executar o alinhamento WbW.");
      return;
    }
    setAlignmentBusy(true);
    setTranscriptionMessage("Alinhando palavras com WhisperX...");
    const baseResult = transcriptionResult;
    const baseTranslations = transcriptionTranslations;
    const jobContext = transcriptionContext;
    const jobInserted = transcriptionInserted;
    try {
      const aligned = await desktopApi.alignTimelineClip(
        project.id, transcriptionAssetId,
        transcriptionContext.sourceStartMs, transcriptionContext.sourceEndMs,
        language,
        baseResult.cues.map(cue => ({ id: cue.id, text: cue.text, startMs: cue.startMs, endMs: cue.endMs }))
      );
      const byId = new Map(aligned.map(cue => [cue.id, cue]));
      // Merge by cue id into the latest result: text edited during the job
      // is preserved and its (now mismatched) aligned words are dropped;
      // cues deleted meanwhile stay deleted.
      const latestResult = resultRef.current ?? baseResult;
      const baseTextById = new Map(baseResult.cues.map(cue => [cue.id, cue.text]));
      let preservedEdits = 0;
      const nextResult = {
        ...latestResult,
        cues: latestResult.cues.map(cue => {
          const match = byId.get(cue.id);
          if (!match) return cue;
          if (cue.text !== baseTextById.get(cue.id)) { preservedEdits += 1; return cue; }
          return { ...cue, words: match.words };
        }),
      };
      setTranscriptionResult(nextResult);
      publishTranscriptionUpdate(nextResult, translationsRef.current, { result: baseResult, translations: baseTranslations },
        { context: jobContext, inserted: jobInserted });
      setTranscriptionMessage(aligned.length + " trechos alinhados pelo WhisperX. "
        + (preservedEdits ? preservedEdits + " trecho(s) editado(s) durante o alinhamento foram preservados sem os tempos de palavra. " : "")
        + (jobInserted ? "Os tempos das palavras na timeline também foram atualizados." : ""));
    } catch (error) {
      setTranscriptionMessage("Falha no alinhamento WhisperX: " + (error instanceof Error ? error.message : String(error)));
    } finally { setAlignmentBusy(false); }
  }

  function insertTranscription() {
    if (!project || !transcriptionResult || !transcriptionContext) return;
    window.dispatchEvent(new CustomEvent("framelab:transcription-ready", {
      detail: {
        projectId: project.id,
        result: transcriptionResult,
        context: transcriptionContext,
        translations: transcriptionTranslations.map(item => ({ id: item.id, text: item.translation }))
      }
    }));
    setTranscriptionMessage("Transcrição inserida na timeline. O resultado foi mantido neste painel para permitir exportação do TXT e alinhamento sem reprocessar o áudio.");
    setTranscriptionInserted(true);
  }

  return {
    transcriptionResult, transcriptionTranslations, alignmentBusy, externalPackageBusy, externalSourceHash, transcriptionInserted, openTranscriptionForClip, loadExistingTranscript,
    alignTranscriptionWords, downloadExternalPackage, importExternalTranslation, insertTranscription, updateTranscriptionCue,
    transcriptionAssetId, setTranscriptionAssetId,
    transcriptionContext, setTranscriptionContext,
    transcriptionLanguage, setTranscriptionLanguage,
    transcriptionModel, setTranscriptionModel,
    transcriptionBusy, transcriptionProgress, setTranscriptionProgress,
    transcriptionMessage, setTranscriptionMessage,
    transcribeSelectedMedia
  };
}
