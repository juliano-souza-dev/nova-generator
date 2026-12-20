import { motionElementLabel } from "./elements";
import type { MotionElement } from "./elements";
import { nullParentsById, validateParentAssignment } from "./parenting";

type Props = {
  /** Id da camada filha (p/ barrar ciclo/ela mesma). */
  childId: string;
  parentId?: string;
  /** Todos os elementos; só os nulos viram opção. */
  elements: MotionElement[];
  onChange: (parentId: string | undefined) => void;
};

/**
 * Seletor de pai (objeto nulo) das propriedades — ver parenting.ts.
 * Vincular não faz a camada pular: ela passa a seguir o transform do
 * nulo (mover/escalar/girar o nulo move os filhos; keyframes do nulo
 * animam todos de uma vez — câmera/parallax).
 */
export default function ParentProperties({ childId, parentId, elements, onChange }: Props) {
  const nulls = elements.filter(element => element.kind === "null" && element.id !== childId);
  const parentsById = nullParentsById(elements);
  return <details open className="property-section">
    <summary>Pai (objeto nulo)</summary>
    <label>Vincular a<select
      value={parentId ?? ""}
      onChange={event => onChange(event.target.value || undefined)}
    >
      <option value="">Nenhum (sem pai)</option>
      {nulls.map(nullElement => {
        const validation = validateParentAssignment(childId, nullElement.id, parentsById);
        return <option key={nullElement.id} value={nullElement.id} disabled={!validation.ok}>
          {motionElementLabel(nullElement)}{validation.ok ? "" : " (criaria ciclo)"}
        </option>;
      })}
    </select></label>
    {parentId && <button
      type="button"
      className="secondary-action"
      onClick={() => onChange(undefined)}
    >Desvincular do pai</button>}
    <small className="mg-hint">
      {nulls.length
        ? "A camada segue o objeto nulo: mover, escalar ou girar o nulo (inclusive por keyframes) move os filhos juntos. Dois nulos com amplitudes diferentes = parallax."
        : "Crie um Objeto nulo (painel de elementos) para vincular esta camada a ele e mover várias camadas de uma vez (câmera/parallax)."}
    </small>
  </details>;
}
