import { useTargetFollowProjectStore } from '@/stores/target-follow-project.store';
import { NavProjectList } from '@/layout/nav-common/NavProjectList';

/** 右侧栏「目标跟随」入口：目标跟随项目列表。 */
export function TargetFollowProjectList() {
  return <NavProjectList store={useTargetFollowProjectStore} kind="target-follow" title="目标跟随" />;
}
