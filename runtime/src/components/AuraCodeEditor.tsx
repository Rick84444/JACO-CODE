import { useOptionalUiLanguage } from '../i18n/UiLanguage';
import { readAuraResponse as apiJson } from '../lib/auraApi.mjs';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Editor, { type Monaco } from '@monaco-editor/react';
import '../lib/monacoSetup';
import { Save, RefreshCw, AlertTriangle, CheckCircle2 } from 'lucide-react';

export interface AuraEditorFile {
  path: string;
  content: string;
  language: string;
  size: number;
  hash: string;
}

interface Props {
  file: AuraEditorFile | null;
  draft?: string;
  onDraftChange?: (path: string, content: string) => void;
  onSaved?: (file: AuraEditorFile) => void;
  onDirtyChange?: (dirty: boolean) => void;
}



export const AuraCodeEditor: React.FC<Props> = ({ file, draft, onDraftChange, onSaved, onDirtyChange }) => {
  const {tr} = useOptionalUiLanguage();
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle'|'saved'|'error'|'conflict'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const editorRef = useRef<any>(null);
  const saveRef = useRef<() => void>(() => {});

  useEffect(() => {
    setSaveState('idle');
    setMessage(null);
    onDirtyChange?.(Boolean(file && (draft ?? file.content) !== file.content));
  }, [file?.path, file?.hash]);

  const value = file ? (draft ?? file.content) : '';
  const dirty = useMemo(() => Boolean(file && value !== file.content), [file, value]);
  useEffect(() => onDirtyChange?.(dirty), [dirty]);

  const save = async () => {
    if (!file || !dirty || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const data = await fetch('/api/aura/workbench/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: file.path, content: value, expectedHash: file.hash }),
      }).then(apiJson);
      const next: AuraEditorFile = {
        ...file,
        content: value,
        size: Number(data.size || new Blob([value]).size),
        hash: String(data.hash),
      };
      setSaveState('saved');
      setMessage(data.changed ? tr('Filen sparades och innehållet kontrollerades.','File saved and contents verified.') : tr('Inga ändringar.','No content change.'));
      onSaved?.(next);
      window.setTimeout(() => setSaveState('idle'), 1800);
    } catch (error: any) {
      const conflict = String(error?.message || '').includes('WORKBENCH_FILE_CONFLICT');
      setSaveState(conflict ? 'conflict' : 'error');
      setMessage(conflict ? tr('Filen ändrades på disken. Läs in den igen innan du sparar.','File changed on disk. Reload before saving.') : (error?.message || String(error)));
    } finally {
      setSaving(false);
    }
  };

  saveRef.current = () => { void save(); };

  const beforeMount = (monaco: Monaco) => {
    monaco.editor.defineTheme('jaco-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [],
      colors: {
        'editor.background': '#323335',
        'editorGutter.background': '#323335',
        'editorLineNumber.foreground': '#aaabad',
        'editorLineNumber.activeForeground': '#d5d6d8',
        'editor.selectionBackground': '#264f78',
      },
    });
  };

  if (!file) {
    return <div className="h-full flex items-center justify-center text-xs text-neutral-400">{tr("Öppna en fil från projektfilerna.", "Open a file from Explorer.")}</div>;
  }

  return (
    <div className="h-full min-h-0 flex flex-col bg-[#323335]">
      <div className="h-8 px-3 border-b border-[#444547] flex items-center justify-between text-[10px] text-neutral-400 shrink-0">
        <div className="truncate">{file.path}</div>
        <div className="flex items-center gap-2">
          {saveState === 'saved' && <span className="text-emerald-400 flex items-center gap-1"><CheckCircle2 className="w-3 h-3" />{tr('sparad','saved')}</span>}
          {(saveState === 'error' || saveState === 'conflict') && <span className="text-amber-400 flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{saveState==='conflict'?tr('versionskonflikt','conflict'):tr('fel','error')}</span>}
          <span>{dirty ? tr('● ändrad','● modified') : tr('sparad','saved')} · {file.language}</span>
          <button
            onClick={() => void save()}
            disabled={!dirty || saving}
            className="px-2 py-1 border border-[#5c5d5f] rounded text-neutral-200 hover:bg-[#464749] disabled:opacity-30 flex items-center gap-1"
            title={tr("Spara (Ctrl/Cmd+S)", "Save (Ctrl/Cmd+S)")}
          >
            {saving ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
            {tr("Spara", "Save")}
          </button>
        </div>
      </div>
      {message && <div className={`px-3 py-1 text-[10px] border-b border-[#444547] ${saveState === 'error' || saveState === 'conflict' ? 'text-amber-300 bg-amber-950/20' : 'text-neutral-300'}`}>{message}</div>}
      <div className="flex-1 min-h-0">
        <Editor
          path={file.path}
          language={file.language}
          value={value}
          theme="jaco-dark"
          beforeMount={beforeMount}
          onMount={(editor) => {
            editorRef.current = editor;
            editor.addCommand(2048 | 49, () => saveRef.current());
          }}
          onChange={(next) => {
            if (file) onDraftChange?.(file.path, next ?? '');
            setSaveState('idle');
          }}
          options={{
            automaticLayout: true,
            minimap: { enabled: true },
            fontSize: 13,
            lineHeight: 20,
            fontLigatures: true,
            scrollBeyondLastLine: false,
            wordWrap: 'off',
            tabSize: 2,
            insertSpaces: true,
            renderWhitespace: 'selection',
            bracketPairColorization: { enabled: true },
            guides: { bracketPairs: true, indentation: true },
            stickyScroll: { enabled: true },
            quickSuggestions: true,
            suggestOnTriggerCharacters: true,
            folding: true,
            glyphMargin: true,
          }}
        />
      </div>
    </div>
  );
};

export default AuraCodeEditor;
