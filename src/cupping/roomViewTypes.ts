import type { RoomStep } from './roomWorkflow'

// Shared serializable view contract, independent of browser transport and JSX.
export type LobbyView = {
  phase:'waiting'|'running'
  method:'sca-103-2024'|'sca-104-2024'
  lots:string[]
  target:number
  joined:number
  clock:null | { elapsedSeconds:number; current:RoomStep & {hint?:string}; next:RoomStep|null; stageIndex?:number; stageVisit?:number; stageSeconds?:number; nextInSeconds?:number; paused?:boolean; elapsedMs?:number; stageElapsedMs?:number }
  joinedAsParticipant?:boolean
  submitted?:boolean
  canSubmit?:boolean
  stageNavigation?:true
  canPrevious?:boolean
  stageReadiness?:{stageIndex:number;ownReady:boolean;ownNumber?:number;ready?:number;people?:{number:number;ready:boolean}[]}
  ownNameMissing?:boolean
  /** Confirmed name of the caller’s scoring seat only, never another member. */
  ownParticipantName?:string
  revealedRoster?:{number:number;name:string|null;submitted:boolean}[]
  cancelled?:boolean
  revealed?:boolean
  progress?:{submitted:number;people:{number:number;completed:number;submitted:boolean}[]}
  results?:{name:string;count:number;mean:number|null;spread:number|null}[]
  descriptiveResults?:{name:string;count:number;intensity:{section:string;count:number;mean:number|null;range?:{min:number;max:number}|null}[];
    tags:{title:string;denominator:number;frequencies:{label:string;count:number}[]}[]}[]
  participantResults?:{number:number;count:number;mean:number|null}[]
}
