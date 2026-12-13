import { createProjectDocumentStore } from './project-documents';

/** 目标跟随工作区：每个打开的项目是一份目标跟随文档。 */
export const useTargetFollowProjectStore = createProjectDocumentStore('target-follow');
