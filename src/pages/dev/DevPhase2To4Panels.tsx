// Re-export kompatibilitas menuju modul panel Developer Console yang sudah dipecah.
import { ObservabilityPanel } from '../../features/dev-console/ObservabilityPanel'
import { InfrastructurePanel } from '../../features/dev-console/InfrastructurePanel'
import { DevToolsPanel } from '../../features/dev-console/DevToolsPanel'
import { SecurityCenterPanel } from '../../features/dev-console/SecurityCenterPanel'

type PanelKind = 'observability' | 'infrastructure' | 'devtools' | 'security'

export function DevPhase2To4Panels({
  kind,
  active,
  refreshSeq = 0,
}: {
  kind: PanelKind
  active: boolean
  refreshSeq?: number
}) {
  if (kind === 'observability') return <ObservabilityPanel active={active} refreshSeq={refreshSeq} />
  if (kind === 'infrastructure') return <InfrastructurePanel active={active} refreshSeq={refreshSeq} />
  if (kind === 'devtools') return <DevToolsPanel active={active} refreshSeq={refreshSeq} />
  return <SecurityCenterPanel active={active} refreshSeq={refreshSeq} />
}
