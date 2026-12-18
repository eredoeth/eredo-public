import { ChevronDown, Globe } from 'lucide-react';
import { type Lang, LANGS, useI18n } from '../i18n';

export function LangSelect() {
  const { lang, setLang, t } = useI18n();
  const current = LANGS.find((l) => l.id === lang) ?? LANGS[0];
  return (
    <label className="lang">
      <Globe size={17} aria-hidden="true" />
      <span className="lang-name">{current.name}</span>
      <span className="lang-code">{current.id}</span>
      <ChevronDown size={15} aria-hidden="true" />
      <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label={t('language')}>
        {LANGS.map((l) => (
          <option key={l.id} value={l.id} lang={l.id}>
            {l.name}
          </option>
        ))}
      </select>
    </label>
  );
}
