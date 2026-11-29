import { BellRing, Share } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useHousehold } from '@/hooks/auth'
import { disablePush, enablePush, pushState, type PushState } from '@/lib/push'
import { friendlyError } from '@/lib/errors'
import { Spinner, useToast } from './ui'

/** Ativar/desativar notificações push neste dispositivo. */
export function PushToggle({ compact }: { compact?: boolean }) {
  const { hid } = useHousehold()
  const toast = useToast()
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { pushState().then(setState).catch(() => setState('unsupported')) }, [])
  if (!state || (compact && (state === 'on' || state === 'unsupported' || state === 'not-configured'))) return null

  const toggle = async () => {
    setBusy(true)
    try {
      const s = state === 'on' ? await disablePush() : await enablePush(hid)
      setState(s)
      if (s === 'on') toast('Notificações ativadas neste telemóvel.')
      if (s === 'denied') toast('As notificações foram bloqueadas. Pode autorizá-las nas definições do telemóvel.', 'alert')
    } catch (e) { toast(friendlyError(e), 'alert') } finally { setBusy(false) }
  }

  const text: Record<PushState, string> = {
    'ios-install': 'No iPhone, as notificações só funcionam com o LAR. instalado: toque em Partilhar › “Adicionar ao ecrã principal” e abra a app a partir do ícone.',
    unsupported: 'Este navegador não suporta notificações push.',
    'not-configured': 'As notificações push ainda não foram configuradas no servidor (ver guia de instalação).',
    denied: 'As notificações estão bloqueadas para o LAR. Autorize-as nas definições do telemóvel (Definições › Notificações › LAR.).',
    off: 'Receba no telemóvel os avisos de stock em falta, validades, orçamento e pagamentos a vencer.',
    on: 'Este telemóvel recebe as notificações da casa.',
  }
  return (
    <div className="card p-4 flex items-start gap-3">
      <span className="h-10 w-10 rounded-xl bg-navy-50 text-navy-600 grid place-items-center shrink-0">{state === 'ios-install' ? <Share size={19} /> : <BellRing size={19} />}</span>
      <div className="flex-1 min-w-0">
        <p className="font-semibold">Notificações no telemóvel</p>
        <p className="text-sm text-ink-muted mt-0.5">{text[state]}</p>
        {(state === 'off' || state === 'on') && (
          <button className={state === 'on' ? 'btn-secondary h-10 mt-3 text-sm' : 'btn-primary h-10 mt-3 text-sm'} onClick={toggle} disabled={busy}>
            {busy ? <Spinner size={16} /> : state === 'on' ? 'Desativar neste telemóvel' : 'Ativar notificações'}
          </button>
        )}
      </div>
    </div>
  )
}
