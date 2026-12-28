import { useEffect, useState, useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { projectService } from "../../../services/projectService";
import { useModal } from "../../../context/ModalContext";
import { useProjects } from "../context/ProjectContext";
import { formatCurrency } from "../../../utils/currencyUtils";
import Icon from "../../../components/common/Icon";
import ModalPortal from "../../../components/common/ModalPortal";
import ProjectDashboardFinance from "../components/ProjectDashboardFinance";
import ProjectDashboardProduction from "../components/ProjectDashboardProduction";
import { prefetchEquipment } from "../components/EquipmentVisualization";
import DateTimeWidget from "./DateTimeWidget";
import MapWidget from "./MapWidget";
import "./ProjectDetailDashboard.css";
import ScrambleText from "../../../components/common/ScrambleText";
import ProjectForm from "../components/ProjectForm";
import AddMilestonePanel from "../../timeline/components/AddMilestonePanel";
import SuiTimeline from "../../timeline/components/SuiTimeline";
import ViewToggle from "../../../components/common/ViewToggle";
import CompositeBentoCard from "../../../components/common/CompositeBentoCard";
import GlassSurface from "../../../components/effects/GlassSurface";
import Grainient from "../../../components/common/Grainient";
import { useAuth } from "../../auth/context/AuthContext";

const TIMELINE_VIEW_OPTIONS = [
  { value: "detailed", icon: "view_comfy", label: "Detailed View" },
  { value: "simple", icon: "view_cozy", label: "Simple View" },
];

const ProjectDetailSkeleton = ({ projectId }) => (
  <div className="project-detail-root">
    <div className="project-detail-header-wrap">
      <div className="pd-top-row">
        <div className="skeleton-base skeleton-title-badge"></div>
        <div className="skeleton-base skeleton-avatar"></div>
      </div>
      <div className="project-main-info">
        <div className="project-hero-area skeleton-hero-area">
          <div className="project-title-stack skeleton-title-stack">
            <div className="skeleton-base skeleton-code-tag"></div>
            <div className="project-name-group">
              <div className="skeleton-base skeleton-project-name"></div>
            </div>
            <div className="project-metadata-row skeleton-metadata-row">
              <div className="skeleton-base skeleton-metadata-item-1"></div>
              <div className="skeleton-base skeleton-metadata-item-2"></div>
              <div className="skeleton-base skeleton-metadata-item-2"></div>
            </div>
          </div>
          <div className="project-hero-stats skeleton-hero-stats">
            <div className="skeleton-base skeleton-stat-box-sm"></div>
            <div className="skeleton-base skeleton-stat-box-sm"></div>
            <div className="skeleton-base skeleton-stat-box-lg"></div>
            <div className="skeleton-base skeleton-stat-box-lg"></div>
          </div>
        </div>
      </div>
    </div>

    <div className="dashboard-content-grid">
      <div className="bento-layout">
        <div className="bento-item lg-rect glass-card no-padding overflow-hidden">
          {projectId ? (
            <div className="project-timeline-preview">
              <SuiTimeline
                projectId={projectId}
                userRole="admin"
                preview={true}
              />
            </div>
          ) : (
            <div className="skeleton-base skeleton-timeline-preview"></div>
          )}
        </div>
        <div className="bento-item sm-square glass-card skeleton-base"></div>
        <div className="bento-item sm-square glass-card skeleton-base"></div>
      </div>
    </div>
  </div>
);

const ProjectDetailDashboard = () => {
  const { projectId } = useParams();
  const navigate = useNavigate();
  const {
    invalidateCache,
    getProjectDetails,
    detailsCache,
    detailsLoading,
    getProjectMilestones,
    milestonesCache,
  } = useProjects();
  const { user, hasPermission, hasRole } = useAuth();
  const isClient = hasRole("client");
  const canEditBudget = hasPermission("budget.edit") && !isClient;
  const canViewClientBudget = isClient && hasPermission("budget.view");
  const currentRole = (user?.roles && user?.roles[0]) || user?.role || "admin";

  const [activeTab] = useState("overview");
  const [showEditModal, setShowEditModal] = useState(false);
  const { showConfirm } = useModal();

  // Local UI state for add milestone panel
  // coding help from Open AI
  const [showAddMilestone, setShowAddMilestone] = useState(false);
  const [showTimelineModal, setShowTimelineModal] = useState(false);
  const [showFinanceModal, setShowFinanceModal] = useState(false);
  const [showProductionModal, setShowProductionModal] = useState(false);
  const [productionViewMode, setProductionViewMode] = useState("hierarchy");
  const [timelineTrigger, setTimelineTrigger] = useState(0);
  const [timelineViewMode, setTimelineViewMode] = useState("detailed");

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const project = detailsCache[projectId];

  const projectMilestones = milestonesCache[projectId] || [];
  const completedCount = projectMilestones.filter(
    (m) => m.status === "completed",
  ).length;
  const remainingCount = projectMilestones.length - completedCount;

  const crewStats = useMemo(() => {
    let deptCount = 0;
    let memberNamesSet = new Set();
    let anonymousCount = 0;
    let leadName = null;
    let leadRole = null;
    let maxLevel = 0;

    if (project?.crew_hierarchy_data) {
      try {
        const parsed =
          typeof project.crew_hierarchy_data === "string"
            ? JSON.parse(project.crew_hierarchy_data)
            : project.crew_hierarchy_data;

        const traverse = (node, currentDepth) => {
          if (!node) return;
          if (currentDepth > maxLevel) maxLevel = currentDepth;
          if (node.department) deptCount++;
          if (node.members && Array.isArray(node.members)) {
            node.members.forEach((m) => {
              const trimmedName = m.name?.trim();
              if (trimmedName) {
                memberNamesSet.add(trimmedName);
                // Extract the first prominent lead if not already found
                if (
                  !leadName &&
                  m.role &&
                  (m.role.toLowerCase().includes("producer") ||
                    m.role.toLowerCase().includes("director"))
                ) {
                  leadName = trimmedName;
                  leadRole = m.role.trim();
                }
              } else if (m.role?.trim()) {
                anonymousCount++;
              }
            });
          }
          if (node.children && Array.isArray(node.children)) {
            node.children.forEach((child) => traverse(child, currentDepth + 1));
          }
        };

        traverse(parsed, 1);
      } catch (err) {
        console.error("Failed to parse crew hierarchy for summary", err);
      }
    }

    return {
      deptCount,
      memberCount: memberNamesSet.size + anonymousCount,
      memberNames: Array.from(memberNamesSet),
      leadName,
      leadRole,
      maxLevel,
    };
  }, [project?.crew_hierarchy_data]);

  const financialStats = useMemo(() => {
    const totalBudget = Number(project?.latest_budget_total) || 0;
    const totalPaid = Number(project?.total_paid) || 0;
    const balance =
      typeof project?.balance === "number"
        ? project.balance
        : Math.max(0, totalBudget - totalPaid);
    const paidPercentage =
      totalBudget > 0
        ? Math.min(100, Math.round((totalPaid / totalBudget) * 100))
        : 0;

    return {
      totalBudget,
      totalPaid,
      balance,
      paidPercentage,
      versionCount: project?.version_count || 1,
    };
  }, [
    project?.latest_budget_total,
    project?.total_paid,
    project?.balance,
    project?.version_count,
  ]);


  const formatDate = (dateStr) => {
    if (!dateStr) return "TBD";
    return new Date(dateStr).toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  };

  useEffect(() => {
    if (!projectId) return;
    getProjectMilestones(projectId);
    prefetchEquipment(projectId);
  }, [projectId, getProjectMilestones, timelineTrigger]);

  useEffect(() => {
    if (!projectId) return;
    getProjectDetails(projectId);
  }, [projectId, getProjectDetails]);

  const handleDelete = async () => {
    const ok = await showConfirm(
      "Are you sure you want to delete this project? All associated data will be permanently removed.",
    );
    if (!ok) return;
    try {
      await projectService.deleteProject(projectId);
      invalidateCache();
      navigate("/admin");
    } catch (err) {
      alert(err.message || "Failed to delete");
    }
  };

  const handleProjectUpdated = () => {
    invalidateCache();
    getProjectDetails(projectId, true);
    setShowEditModal(false);
  };

  const handleBack = () => {
    if (hasRole("client")) {
      navigate("/dashboard");
    } else if (hasRole(["crew", "department head"])) {
      navigate("/crew-dashboard");
    } else {
      navigate("/admin");
    }
  };

  const openBudget = () => {
    if (canEditBudget) {
      navigate(`/admin-budget?projectId=${projectId}`);
    } else if (canViewClientBudget) {
      navigate(`/budget?projectId=${projectId}`);
    }
  };

  if (detailsLoading && !project)
    return <ProjectDetailSkeleton projectId={projectId} />;
  if (!project) return null;

  return (
    <div className="project-detail-root">
      <div className="project-detail-header-wrap">
        <div className="pd-top-row">
          <button className="back-to-admin" onClick={handleBack}>
            <Icon name="arrow_back" modifiers="md" />
            <span>Back</span>
          </button>
          <div className="pd-top-row-actions">
            {hasPermission("project.edit") && (
              <button
                className="project-hero-btn edit global-glass-effect"
                onClick={() => setShowEditModal(true)}
                title="Edit Project"
              >
                <Icon name="edit" modifiers="md" />
              </button>
            )}
            {hasPermission("project.delete") && (
              <button
                className="project-hero-btn delete global-glass-effect"
                onClick={handleDelete}
                title="Delete Project"
              >
                <Icon name="delete" modifiers="md" />
              </button>
            )}
          </div>
        </div>

        <div className="project-main-info">
          <div
            className="project-hero-area"
            style={{ borderLeft: `8px solid ${project.color}` }}
          >
            {project.project_image && (
              <div className="project-hero-bg-image-wrap">
                <img
                  src={
                    project.project_image.startsWith("image/")
                      ? `data:${project.project_image}`
                      : project.project_image
                  }
                  alt=""
                  className="project-hero-bg-image"
                />
                <div className="project-hero-bg-overlay" />
              </div>
            )}
            <div className="project-title-stack">
              <span
                className="project-code-tag"
                style={{ color: project.color }}
              >
                {project.code_name}
              </span>
              <div className="project-name-group">
                <ScrambleText as="h1" text={project.project_name} />
                {hasPermission("project.edit") && (
                  <button
                    className="project-hero-btn edit global-glass-effect"
                    onClick={() => setShowEditModal(true)}
                  >
                    <Icon name="edit" modifiers="md" />
                  </button>
                )}
              </div>
              <div className="project-metadata-row">
                <p className="project-location-text">
                  <Icon name="location_on" modifiers="xs" />
                  {project.location || "Location not specified"}
                </p>
                <p className="project-location-text">
                  <Icon name="calendar_month" modifiers="xs" />
                  <span>Start: {formatDate(project.start_date)}</span>
                </p>
                <p className="project-location-text">
                  <Icon name="event_available" modifiers="xs" />
                  <span>Delivery: {formatDate(project.end_date)}</span>
                </p>
              </div>
            </div>

            <div className="project-hero-stats">
              <div className="hero-stat-box">
                <label>Milestones</label>
                <span className="success-text">{completedCount}</span>
              </div>
              <div className="hero-stat-box">
                <label>Remaining</label>
                <span className="warning-text">{remainingCount}</span>
              </div>
              <div
                className={`hero-stat-box ${canEditBudget || canViewClientBudget ? "clickable" : ""}`}
                onClick={openBudget}
                // keyboard access when it navigates
                role={canEditBudget || canViewClientBudget ? "link" : undefined}
                tabIndex={canEditBudget || canViewClientBudget ? 0 : undefined}
                onKeyDown={(e) => {
                  if (e.key === "Enter") openBudget();
                }}
                title={
                  canEditBudget
                    ? "Open full interactive budget view"
                    : canViewClientBudget
                      ? "View project budget"
                      : undefined
                }
              >
                <label>Budget</label>
                <span>{formatCurrency(project.latest_budget_total)}</span>
              </div>
              <div className="hero-stat-box">
                <label>Balance</label>
                <span
                  className={
                    project.balance > 0 ? "warning-text" : "success-text"
                  }
                >
                  {formatCurrency(project.balance)}
                </span>
              </div>
            </div>
          </div>
          <div className="map-widget-wrapper">
            <MapWidget
              location={project.location}
              routeLocations={project.route_locations}
              dateStr={project.start_date}
              projectId={projectId}
              projectData={project}
              onUpdate={handleProjectUpdated}
            />
          </div>
          <div className="datetime-widget-wrapper">
            <DateTimeWidget />
          </div>
        </div>
      </div>

      <div className="dashboard-content-grid">
        <>
          {activeTab === "overview" && (
            <div className="bento-layout fade-in">
              <div className="bento-item lg-rect glass-card no-padding overflow-hidden">
                <div
                  className="project-timeline-preview"
                  onClick={() => setShowTimelineModal(true)}
                >
                  <SuiTimeline
                    projectId={projectId}
                    userRole={currentRole}
                    preview={true}
                  />
                </div>
              </div>

              <CompositeBentoCard
                onClick={() => {
                  setProductionViewMode("hierarchy");
                  setShowProductionModal(true);
                }}
                pillContent={
                  <div className="summary-lead-container">
                    <GlassSurface
                      className="summary-avatar"
                      width="40px"
                      height="40px"
                      borderRadius="50%"
                      blur={6}
                      opacity={0}
                      backgroundOpacity={0}
                    >
                      <span className="summary-avatar-initial">
                        {crewStats.leadName && crewStats.leadName !== "TBD"
                          ? crewStats.leadName.charAt(0)
                          : "?"}
                      </span>
                    </GlassSurface>
                    <div className="summary-lead-text">
                      <span className="summary-lead-name">
                        {crewStats.leadName}
                      </span>
                      <span className="summary-lead-role">
                        {crewStats.leadRole}
                      </span>
                    </div>
                  </div>
                }
                bottomContent={
                  <div className="summary-bento-middle">
                    <div className="summary-bento-header-group">
                      <h3 className="summary-bento-title">Crew Hierarchy</h3>
                      <div className="summary-bento-subtitle">
                        <span className="summary-stat-item">
                          Nodes: <strong>{crewStats.deptCount}</strong>
                        </span>
                        <span className="bento-stat-spacer"></span>
                        <span className="summary-stat-item">
                          Levels: <strong>{crewStats.maxLevel}</strong>
                        </span>
                      </div>
                    </div>
                    <div className="summary-progress-container">
                      <div className="summary-progress-bar">
                        <div
                          className="summary-progress-fill"
                          style={{ width: "34%" }}
                        ></div>
                      </div>
                      <div className="summary-progress-labels">
                        <span>Production Crew Allocation</span>
                        <span className="summary-progress-value">34%</span>
                      </div>
                    </div>
                  </div>
                }
                rightContent={
                  <div className="summary-bento-top-right">
                    <GlassSurface
                      className="summary-selector"
                      width="max-content"
                      height="auto"
                      borderRadius="30px"
                      blur={10}
                      opacity={0.4}
                      backgroundOpacity={0.2}
                      title={`${crewStats.memberCount} Crew Members`}
                    >
                      <div className="summary-selector-icon">
                        <Icon name="groups" modifiers="sm" />
                      </div>
                      <span className="summary-selector-text">{crewStats.memberCount} Crew</span>
                      <Icon
                        name="expand_more"
                        modifiers="sm"
                        className="summary-selector-caret"
                      />
                    </GlassSurface>
                  </div>
                }
              />

              <div
                className="bento-item sm-square glass-card equipment-bento-card clickable-bento-card"
                onClick={() => {
                  setProductionViewMode("equipment");
                  setShowProductionModal(true);
                }}
              >
                <div className="equipment-grainient-wrapper">
                  <Grainient className="equipment-grainient-canvas" />
                </div>
                <div className="equipment-bento-inner">
                  <div className="summary-bento-top">
                    {(() => {
                      let heroImg = null;
                      let heroTitle = "ARRI Alexa";
                      let activeDeptsCount = 0;

                      try {
                        if (project?.equipment_data) {
                          const parsed =
                            typeof project.equipment_data === "string"
                              ? JSON.parse(project.equipment_data)
                              : project.equipment_data;
                          if (parsed?.hero) {
                            if (parsed.hero.image) heroImg = parsed.hero.image;
                            if (parsed.hero.name) heroTitle = parsed.hero.name;
                          }
                          if (parsed?.departments) {
                            activeDeptsCount = parsed.departments.filter(
                              (d) => d.items && d.items.length > 0,
                            ).length;
                          }
                        }
                      } catch (e) {}

                      return (
                        <>
                          <GlassSurface
                            className="equipment-preview"
                            width="120px"
                            height="120px"
                            borderRadius="16px"
                            blur={10}
                            opacity={0}
                            backgroundOpacity={0}
                          >
                            <div
                              className="hero-camera-image"
                              style={{
                                width: "100%",
                                height: "100%",
                                borderRadius: 0,
                                border: "none",
                                boxShadow: "none",
                                position: "absolute",
                                top: 0,
                                left: 0,
                              }}
                            >
                              {heroImg ? (
                                <img src={heroImg} alt={heroTitle} />
                              ) : (
                                <Icon
                                  name="videocam"
                                  modifiers="xl"
                                  className="equipment-icon-opacity"
                                />
                              )}
                            </div>
                            <div className="equipment-preview-overlay">
                              <span className="equipment-preview-title">
                                {heroTitle}
                              </span>
                            </div>
                          </GlassSurface>
                          <GlassSurface
                            className="summary-selector"
                            width="max-content"
                            height="auto"
                            borderRadius="30px"
                            blur={10}
                            opacity={0.4}
                            backgroundOpacity={0.2}
                          >
                            <div className="summary-selector-icon">
                              <Icon name="inventory" modifiers="sm" />
                            </div>
                            <span>{activeDeptsCount} Departments</span>
                            <Icon
                              name="expand_more"
                              modifiers="sm"
                              className="summary-selector-caret"
                            />
                          </GlassSurface>
                        </>
                      );
                    })()}
                  </div>

                  <div className="summary-bento-middle">
                    <h3 className="summary-bento-title">Equipment</h3>
                    <span className="summary-bento-subtitle">
                      Allocated: <strong>85%</strong>
                    </span>
                  </div>

                  <div className="summary-progress-container">
                    <div className="summary-progress-bar">
                      <div
                        className="summary-progress-fill"
                        style={{ width: "85%" }}
                      ></div>
                    </div>
                    <div className="summary-progress-labels">
                      <span>Utilization</span>
                      <span>85%</span>
                    </div>
                  </div>
                </div>
              </div>

              <CompositeBentoCard
                className="finance-bento-card"
                onClick={() => setShowFinanceModal(true)}
                pillContent={
                  <div className="summary-lead-container">
                    <GlassSurface
                      className="summary-avatar finance-avatar"
                      width="40px"
                      height="40px"
                      borderRadius="50%"
                      blur={6}
                      opacity={0}
                      backgroundOpacity={0}
                    >
                      <Icon name="payments" modifiers="sm" />
                    </GlassSurface>
                    <div className="summary-lead-text">
                      <span className="summary-lead-name">
                        {formatCurrency(financialStats.totalBudget)}
                      </span>
                      <span className="summary-lead-role">Total Budget</span>
                    </div>
                  </div>
                }
                bottomContent={
                  <div className="summary-bento-middle">
                    <div className="summary-bento-header-group">
                      <h3 className="summary-bento-title">Financial Snapshot</h3>
                      <div className="summary-bento-subtitle">
                        <span className="summary-stat-item">
                          Paid:{" "}
                          <strong className="finance-stat-highlight">
                            {formatCurrency(financialStats.totalPaid, true, 0)}
                          </strong>
                        </span>
                        <span className="bento-stat-spacer"></span>
                        <span className="summary-stat-item">
                          Balance:{" "}
                          <strong>{formatCurrency(financialStats.balance, true, 0)}</strong>
                        </span>
                      </div>
                    </div>
                    <div className="summary-progress-container">
                      <div className="summary-progress-bar">
                        <div
                          className="summary-progress-fill finance-progress-fill"
                          style={{
                            width: `${financialStats.paidPercentage}%`,
                          }}
                        ></div>
                      </div>
                      <div className="summary-progress-labels">
                        <span>Disbursement Progress</span>
                        <span className="summary-progress-value">
                          {financialStats.paidPercentage}%
                        </span>
                      </div>
                    </div>
                  </div>
                }
                rightContent={
                  <div className="summary-bento-top-right">
                    <GlassSurface
                      className="summary-selector"
                      width="max-content"
                      height="auto"
                      borderRadius="30px"
                      blur={10}
                      opacity={0.4}
                      backgroundOpacity={0.2}
                      title={`Version ${financialStats.versionCount} Budget`}
                    >
                      <div className="summary-selector-icon">
                        <Icon name="receipt_long" modifiers="sm" />
                      </div>
                      <span className="summary-selector-text">v{financialStats.versionCount} Budget</span>
                      <Icon
                        name="expand_more"
                        modifiers="sm"
                        className="summary-selector-caret"
                      />
                    </GlassSurface>
                  </div>
                }
              />
            </div>
          )}

          {showTimelineModal && (
            <ModalPortal
              onClose={() => setShowTimelineModal(false)}
              size="large"
              className="global-modal-glass timeline-glass-override"
            >
              <div className="timeline-modal-container">
                <div className="modal-header-section">
                  <div className="timeline-header-top-row">
                    <div className="timeline-header-title-group">
                      <div>
                        <h2>Project Timeline</h2>
                        <p>Manage and track project milestones</p>
                      </div>
                      {hasPermission("milestone.create") && (
                        <button
                          className="btn-neo btn-neo-solid"
                          onClick={() => setShowAddMilestone(true)}
                        >
                          <Icon name="add" modifiers="sm" />
                          <span>Add Milestone</span>
                        </button>
                      )}
                    </div>

                    <ViewToggle
                      value={timelineViewMode}
                      onChange={setTimelineViewMode}
                      ariaLabel="Timeline view mode"
                      options={TIMELINE_VIEW_OPTIONS}
                    />
                  </div>

                  <div className="timeline-legend-wrapper">
                    <div className="timeline-status-legend">
                      <div className="timeline-legend-item">
                        <div className="timeline-legend-dot pending" />
                        <span className="timeline-legend-label">Pending</span>
                      </div>
                      <div className="timeline-legend-item">
                        <div className="timeline-legend-dot in-progress" />
                        <span className="timeline-legend-label">
                          In Progress
                        </span>
                      </div>
                      <div className="timeline-legend-item">
                        <div className="timeline-legend-dot completed" />
                        <span className="timeline-legend-label">Completed</span>
                      </div>
                    </div>
                  </div>
                </div>

                {showAddMilestone && (
                  <ModalPortal
                    onClose={() => setShowAddMilestone(false)}
                    size="medium"
                    className="global-modal-glass"
                  >
                    <AddMilestonePanel
                      projectId={projectId}
                      userRole={currentRole}
                      onSuccess={() => {
                        setTimelineTrigger((prev) => prev + 1);
                        setShowAddMilestone(false);
                      }}
                      onClose={() => setShowAddMilestone(false)}
                    />
                  </ModalPortal>
                )}

                <div className="project-timeline-embedded-wrap">
                  <SuiTimeline
                    projectId={projectId}
                    userRole={currentRole}
                    updateTrigger={timelineTrigger}
                    viewMode={timelineViewMode}
                  />
                </div>
              </div>
            </ModalPortal>
          )}

          {showFinanceModal && (
            <ProjectDashboardFinance
              projectId={projectId}
              onClose={() => setShowFinanceModal(false)}
              projectTotalPaid={project.total_paid}
            />
          )}

          {showProductionModal && (
            <ProjectDashboardProduction
              project={project}
              onClose={() => setShowProductionModal(false)}
              viewMode={productionViewMode}
            />
          )}
        </>
      </div>

      {showEditModal && (
        <ModalPortal
          onClose={() => setShowEditModal(false)}
          className="global-modal-glass"
        >
          <ProjectForm
            editingProject={project}
            onAdded={handleProjectUpdated}
            onCancelEdit={() => setShowEditModal(false)}
          />
        </ModalPortal>
      )}
    </div>
  );
};

export default ProjectDetailDashboard;
