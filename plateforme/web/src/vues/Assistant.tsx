import { FormEvent, useRef, useState } from 'react'
import { api } from '../api'

type Message = { de: 'u' | 'a'; texte: string; outils?: string[]; attente?: boolean }

const SUGGESTIONS = ['Gazole le moins cher près de Toulon', 'Prévision du gazole dans le Var', 'Combien ma flotte peut-elle économiser ?', 'Prépare une alerte pour ma flotte']

export function VueAssistant({ allerValidations }: { allerValidations?: () => void }) {
  const [msgs, setMsgs] = useState<Message[]>([{ de: 'a', texte: 'Bonjour ! Je réponds à partir des prix relevés en base. Les actions vers un client (alerte, rapport) attendent toujours une validation humaine.' }])
  const [q, setQ] = useState('')
  const [occupe, setOccupe] = useState(false)
  const fil = useRef(`fil-${Date.now()}`)

  const envoyer = async (texte: string) => {
    if (!texte.trim() || occupe) return
    setMsgs(m => [...m, { de: 'u', texte }]); setQ(''); setOccupe(true)
    try {
      const r = await api('/assistant/chat', { message: texte, threadId: fil.current })
      setMsgs(m => [...m, { de: 'a', texte: r.texte || (r.enAttenteValidation ? 'J’ai préparé une action : elle attend votre validation.' : '…'), outils: r.outils, attente: r.enAttenteValidation }])
    } catch (e: any) {
      setMsgs(m => [...m, { de: 'a', texte: `Désolé, ${e.message}` }])
    } finally { setOccupe(false) }
  }

  return (
    <section className="v" aria-labelledby="h-as">
      <div className="top">
        <div><h1 id="h-as">Posez votre question sur les prix</h1><p className="muted" style={{ margin: '8px 0 0' }}>L’agent superviseur oriente la demande vers l’agent stations, analyse ou accompagnement.</p></div>
      </div>
      <div className="chat">
        <span className="ch-h">Assistant CarbuSmart</span>
        <div className="msgs" aria-live="polite">
          {msgs.map((m, i) => (
            <div key={i} className={`m ${m.de}`}>
              <span className="who">{m.de === 'u' ? 'Vous' : 'Assistant'}</span>
              <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{m.texte}</p>
              {m.outils && m.outils.length > 0 && <span className="src">Outils utilisés : {m.outils.join(', ')}</span>}
              {m.attente && allerValidations && <button className="btn s" style={{ marginTop: 8 }} type="button" onClick={allerValidations}>Voir l’action à valider</button>}
            </div>))}
          {occupe && <div className="m a"><span className="who">Assistant</span><p style={{ margin: 0 }}>Je cherche…</p></div>}
        </div>
        <div className="sugg">{SUGGESTIONS.map(s => <button key={s} type="button" onClick={() => envoyer(s)}>{s}</button>)}</div>
        <form className="ask" onSubmit={(e: FormEvent) => { e.preventDefault(); envoyer(q) }}>
          <label htmlFor="q" className="sr">Votre question</label>
          <input id="q" value={q} onChange={e => setQ(e.target.value)} placeholder="Ex. : SP98 le moins cher près de Toulon" autoComplete="off" maxLength={2000} />
          <button className="btn p" type="submit" disabled={occupe}>Envoyer</button>
        </form>
        <p className="small muted" style={{ margin: 0 }}>Ne saisissez pas de nom ni de donnée personnelle : les questions sont traitées par le modèle IA configuré via Groq (identifiant technique pseudonymisé).</p>
      </div>
    </section>
  )
}
