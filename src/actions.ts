import type { Mode, Runtime, Session, Workspace } from './session';
import type { LocalDbPage, Prefs, Route, Section } from './desktop';
import type { Translate } from './locale';
import type { SessionLibrary } from './library';
import type { Inspector } from './activity';
import type {EmbeddedTarget} from './embedded';

export interface DesktopActions {
  inspector:Inspector;embeddedTarget(target:EmbeddedTarget):void;
  toolPage(page:'projects'|'plugins'|'schedules'|'artifacts'|'skills'):void;
  openLocalDb(page:LocalDbPage):void;
  useSkill(name:string):void;
  library: SessionLibrary; chooseLanguage():void; report(message:string):void; openFork(id:string):void;
  t: Translate; runtime?: Runtime; title: string; route: Route; prefs: Prefs;
  search(): void; settings(tab?: Section): void; dismiss(): void; open(row: Session): void;
  go(route: Route): void; start(project?: string, mode?: Mode): void;
  logout(): void; showHelp(): void;
}
export interface WorkspaceActions extends DesktopActions {
  addFiles(files:File[]):void; transfers:Set<AbortController>;
  project?: Workspace; addProject(): Promise<void>; editInstructions(): void; submitted(id: string): void;
}
