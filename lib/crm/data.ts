import "server-only";

import { unstable_cache } from "next/cache";
import { Prisma, type AppRole, type OpportunityOrigin, type OpportunityStage } from "@prisma/client";
import { cache } from "react";

import {
  parseAnalyticsDateRange,
  parseAnalyticsReportMode,
  type AnalyticsReportMode,
} from "@/lib/analytics/report-period";
import { calculateConversionRate } from "@/lib/analytics/conversion-rate";
import { ANALYTICS_ROLES, CRM_OPERATOR_ROLES, CRM_VIEW_ROLES, DASHBOARD_ROLES, DEAL_ROLES, FINANCE_ROLES, USER_ADMIN_ROLES, hasRole } from "@/lib/auth/permissions";
import { requireActor } from "@/lib/auth/session";
import { readAuditDiff, type AuditDiffEntry } from "@/lib/audit/labels";
import { OPEN_STAGES } from "@/lib/crm/constants";
import type { CustomerExcelExportRow } from "@/lib/crm/customer-excel";
import { formatPurchaseOrderNo, purchaseOrderCustomerCodeBase } from "@/lib/crm/numbers";
import { allBrands, brandScopedClient } from "@/lib/brand/prisma-extension";
import type { Brand } from "@/lib/brand/config";
import { resolveRequestBrand } from "@/lib/brand/request-brand";
import { CUSTOMER_ACTIVITY_LABELS, DEFAULT_REPEAT_ORDER_INTERVALS, resolveCustomerActivityStatus } from "@/lib/crm/reminder-types";
import { pageCountFor, sliceArgs } from "@/lib/pagination";
import { getPrismaClient } from "@/lib/prisma";

export type PipelineOpportunity = {
  id: string;
  opportunityNo: string;
  title: string;
  stage: OpportunityStage;
  origin: OpportunityOrigin;
  version: number;
  productName: string | null;
  nextAction: string | null;
  nextActionAt: string | null;
  cancelReason: string | null;
  /** ISO timestamp kapan kartu masuk tahap sekarang; null untuk data lama. */
  stageEnteredAt: string | null;
  /** ISO timestamp saat kartu di-pin; null berarti tidak di-pin. */
  pinnedAt: string | null;
  createdAt: string;
  updatedAt: string;
  productCategory: { id: string; name: string } | null;
  customer: {
    id: string;
    customerNo: string;
    name: string;
    companyName: string | null;
    notes: string | null;
  };
  activityCount: number;
  salesPic: { id: string; name: string } | null;
  purchaseOrder: {
    id: string;
    purchaseOrderNo: string;
    status: "DRAFT" | "AGREED" | "SUPERSEDED" | "CANCELLED";
    productName: string;
    garmentType: "JERSEY" | "NON_JERSEY" | "AKSESORI" | null;
    productCategory: { id: string; name: string } | null;
    totalQuantity: number;
    depositAmount: string | null;
    deadline: string | null;
  } | null;
  invoice: {
    id: string;
    invoiceNo: string;
    purchaseOrderId: string;
    status: "DRAFT" | "ISSUED" | "SUPERSEDED" | "CANCELLED";
    version: number;
    total: string;
    issuedAt: string | null;
    pendingPayment: { kind: "LUNAS" | "DP" | "DEPOSIT"; initialDueAt: string | null } | null;
  } | null;
  salesOrder: {
    id: string;
    salesOrderNo: string;
    paymentKind: "LUNAS" | "DP" | "DEPOSIT" | null;
  } | null;
};

const opportunitySummarySelect = {
  id: true,
  opportunityNo: true,
  title: true,
  stage: true,
  origin: true,
  version: true,
  productName: true,
  nextAction: true,
  nextActionAt: true,
  cancelReason: true,
  stageEnteredAt: true,
  pinnedAt: true,
  createdAt: true,
  updatedAt: true,
  customer: {
    select: {
      id: true,
      customerNo: true,
      name: true,
      companyName: true,
      notes: true,
    },
  },
  productCategory: { select: { id: true, name: true } },
  salesPic: { select: { id: true, name: true } },
  purchaseOrders: {
    select: {
      id: true,
      purchaseOrderNo: true,
      status: true,
      productName: true,
      garmentType: true,
      productCategory: { select: { id: true, name: true } },
      sizes: { select: { quantity: true } },
      deposit: { select: { amount: true } },
      deadline: true,
    },
    orderBy: { revision: "desc" },
    take: 1,
  },
  invoices: {
    select: { id: true, invoiceNo: true, purchaseOrderId: true, status: true, version: true, total: true, issuedAt: true, pendingPayment: { select: { kind: true, initialDueAt: true } } },
    orderBy: { revision: "desc" },
    take: 1,
  },
  salesOrders: {
    where: { status: "ACTIVE" },
    select: { id: true, salesOrderNo: true, payment: { select: { kind: true } } },
    take: 1,
  },
  _count: { select: { communicationActivities: true } },
} satisfies Prisma.OpportunitySelect;

const getCachedPipelineData = unstable_cache(
  async (actorRole: AppRole, brand: Brand) => {
    const prisma = brandScopedClient(getPrismaClient(), brand);
    const where = { customer: { archivedAt: null } } satisfies Prisma.OpportunityWhereInput;
    const [rows, total] = await Promise.all([
      prisma.opportunity.findMany({
        relationLoadStrategy: "join",
        where,
        select: opportunitySummarySelect,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: 500,
      }),
      prisma.opportunity.count({ where }),
    ]);

    const opportunities: PipelineOpportunity[] = rows.map((row) => ({
    id: row.id,
    opportunityNo: row.opportunityNo,
    title: row.title,
    stage: row.stage,
    origin: row.origin,
    version: row.version,
    productName: row.productName,
    nextAction: row.nextAction,
    nextActionAt: row.nextActionAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    stageEnteredAt: row.stageEnteredAt?.toISOString() ?? null,
    pinnedAt: row.pinnedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    productCategory: row.productCategory,
    customer: row.customer,
    activityCount: row._count.communicationActivities,
    salesPic: row.salesPic,
    purchaseOrder: row.purchaseOrders[0] ? {
      id: row.purchaseOrders[0].id,
      purchaseOrderNo: row.purchaseOrders[0].purchaseOrderNo,
      status: row.purchaseOrders[0].status,
      productName: row.purchaseOrders[0].productName,
      garmentType: row.purchaseOrders[0].garmentType,
      productCategory: row.purchaseOrders[0].productCategory,
      totalQuantity: row.purchaseOrders[0].sizes.reduce((sum, item) => sum + item.quantity, 0),
      depositAmount: row.purchaseOrders[0].deposit?.amount.toString() ?? null,
      deadline: row.purchaseOrders[0].deadline?.toISOString() ?? null,
    } : null,
    invoice: row.invoices[0] ? { ...row.invoices[0], total: row.invoices[0].total.toString(), issuedAt: row.invoices[0].issuedAt?.toISOString() ?? null, pendingPayment: row.invoices[0].pendingPayment ? { ...row.invoices[0].pendingPayment, initialDueAt: row.invoices[0].pendingPayment.initialDueAt?.toISOString() ?? null } : null } : null,
    salesOrder: row.salesOrders[0] ? {
      id: row.salesOrders[0].id,
      salesOrderNo: row.salesOrders[0].salesOrderNo,
      paymentKind: row.salesOrders[0].payment?.kind ?? null,
    } : null,
  }));

  return { opportunities, total, truncated: total > rows.length, actorRole };
  },
  ["pipeline-data", "product-category-v2", "branded"],
  { tags: ["pipeline-data"], revalidate: 30 },
);

export async function getPipelineData() {
  const actor = await requireActor(CRM_VIEW_ROLES);
  return getCachedPipelineData(actor.role, await resolveRequestBrand());
}

const getCachedCustomerOptions = unstable_cache(
  async (brand: Brand) => {
    return brandScopedClient(getPrismaClient(), brand).customer.findMany({
      where: { archivedAt: null, lifecycle: "CUSTOMER" },
      select: { id: true, customerNo: true, name: true, companyName: true, whatsapp: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: 500,
    });
  },
  ["customer-options", "branded"],
  { tags: ["customer-options"], revalidate: 60 },
);

export async function getCustomerOptions() {
  await requireActor(CRM_VIEW_ROLES);
  return getCachedCustomerOptions(await resolveRequestBrand());
}

export type CustomerSort = "customerNo" | "name" | "opportunities" | "updatedAt";
export type SortDirection = "asc" | "desc";
export type CustomerSegment = "all" | "archived";

type CustomerListQuery = {
  query: string;
  segment: CustomerSegment;
  sort: CustomerSort;
  direction: SortDirection;
};

function customerWhere(actor: { id: string; role: AppRole }, query: string, segment: CustomerSegment) {
  const normalizedQuery = query.trim().slice(0, 80);
  const segmentWhere = segment === "archived"
    ? { archivedAt: { not: null } }
    : { archivedAt: null };

  return {
    ...segmentWhere,
    lifecycle: "CUSTOMER" as const,
    ...(normalizedQuery
      ? {
          OR: [
            { name: { contains: normalizedQuery, mode: "insensitive" as const } },
            { companyName: { contains: normalizedQuery, mode: "insensitive" as const } },
            { customerNo: { contains: normalizedQuery, mode: "insensitive" as const } },
            { whatsapp: { contains: normalizedQuery, mode: "insensitive" as const } },
            { email: { contains: normalizedQuery, mode: "insensitive" as const } },
            { instagram: { contains: normalizedQuery, mode: "insensitive" as const } },
            { city: { contains: normalizedQuery, mode: "insensitive" as const } },
            { customerType: { name: { contains: normalizedQuery, mode: "insensitive" as const } } },
            { leadSource: { name: { contains: normalizedQuery, mode: "insensitive" as const } } },
            { salesPic: { name: { contains: normalizedQuery, mode: "insensitive" as const } } },
          ],
        }
      : {}),
  } satisfies Prisma.CustomerWhereInput;
}

async function getRepeatOrderIntervals(): Promise<readonly number[]> {
  const profile = await getPrismaClient().businessProfile.findFirst({ select: { repeatOrderIntervals: true } });
  return profile?.repeatOrderIntervals?.length ? profile.repeatOrderIntervals : DEFAULT_REPEAT_ORDER_INTERVALS;
}

function latestOrderByCustomer(orders: Array<{ acceptedAt: Date; opportunity: { customerId: string } }>) {
  const latest = new Map<string, Date>();
  for (const order of orders) {
    const customerId = order.opportunity.customerId;
    if (!latest.has(customerId)) latest.set(customerId, order.acceptedAt);
  }
  return latest;
}

function customerOrderBy(sort: CustomerSort, direction: SortDirection) {
  return (
    sort === "opportunities"
      ? [{ opportunities: { _count: direction } }, { id: "asc" as const }]
      : [{ [sort]: direction }, { id: "asc" as const }]
  ) satisfies Prisma.CustomerOrderByWithRelationInput[];
}

export async function getCustomers({
  query,
  segment,
  page,
  pageSize,
  sort,
  direction,
}: {
  query: string;
  segment: CustomerSegment;
  page: number;
  pageSize: number;
  sort: CustomerSort;
  direction: SortDirection;
}) {
  const actor = await requireActor(CRM_VIEW_ROLES);
  const where = customerWhere(actor, query, segment);
  const prisma = getPrismaClient();
  const orderBy = customerOrderBy(sort, direction);

  const [items, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      select: {
        id: true,
        customerNo: true,
        version: true,
        name: true,
        companyName: true,
        whatsapp: true,
        email: true,
        instagram: true,
        address: true,
        city: true,
        notes: true,
        orderReminderEnabled: true,
        customerTypeId: true,
        leadSourceId: true,
        salesPicId: true,
        customerType: { select: { name: true } },
        leadSource: { select: { name: true } },
        salesPic: { select: { id: true, name: true, isActive: true } },
        archivedAt: true,
        updatedAt: true,
        _count: { select: { opportunities: true } },
        opportunities: {
          select: { updatedAt: true, stage: true },
          orderBy: { updatedAt: "desc" },
          take: 1,
        },
        reminders: {
          where: { resolvedAt: null, type: "REACTIVATION" },
          select: {
            type: true,
            dueAt: true,
            sourceSalesOrder: {
              select: { id: true, salesOrderNo: true, acceptedAt: true },
            },
          },
          orderBy: { dueAt: "asc" },
          take: 1,
        },
      },
      orderBy,
      ...sliceArgs(page, pageSize),
    }),
    prisma.customer.count({ where }),
  ]);
  const customerIds = items.map((item) => item.id);
  const [openOpportunities, latestOrders, intervals] = customerIds.length
    ? await Promise.all([
        prisma.opportunity.findMany({
          where: { customerId: { in: customerIds }, stage: { in: OPEN_STAGES } },
          select: { customerId: true },
          distinct: ["customerId"],
        }),
        prisma.salesOrder.findMany({
          where: { status: "ACTIVE", opportunity: { customerId: { in: customerIds } } },
          select: { acceptedAt: true, opportunity: { select: { customerId: true } } },
          orderBy: { acceptedAt: "desc" },
        }),
        getRepeatOrderIntervals(),
      ])
    : [[], [], DEFAULT_REPEAT_ORDER_INTERVALS];
  const openCustomerIds = new Set(openOpportunities.map((item) => item.customerId));
  const latestOrderDates = latestOrderByCustomer(latestOrders);
  return {
    items: items.map((item) => {
      const latestOrderAt = item.reminders[0]?.sourceSalesOrder?.acceptedAt ?? latestOrderDates.get(item.id) ?? null;
      const hasOpenOpportunity = openCustomerIds.has(item.id);
      return {
        ...item,
        hasOpenOpportunity,
        latestOrderAt,
        activityStatus: resolveCustomerActivityStatus({
          reminders: item.reminders,
          latestOrderAt,
          intervals,
          hasOpenOpportunity,
        }),
      };
    }),
    total,
    pageCount: pageCountFor(total, pageSize),
  };
}

export async function getCustomersForExport({
  query,
  segment,
  sort,
  direction,
  offset = 0,
  limit = 5000,
}: CustomerListQuery & { offset?: number; limit?: number }): Promise<{ rows: CustomerExcelExportRow[]; total: number | null }> {
  const actor = await requireActor(CRM_OPERATOR_ROLES);
  const where = customerWhere(actor, query, segment);
  const [items, total] = await Promise.all([getPrismaClient().customer.findMany({
    where,    select: {
      id: true,
      customerNo: true,
      name: true,
      companyName: true,
      whatsapp: true,
      email: true,
      instagram: true,
      address: true,
      city: true,
      notes: true,
      updatedAt: true,
      customerType: { select: { name: true } },
      leadSource: { select: { name: true } },
      salesPic: { select: { name: true } },
      archivedAt: true,
      _count: { select: { opportunities: true } },
      opportunities: {
        select: { updatedAt: true, stage: true },
        orderBy: { updatedAt: "desc" },
        take: 1,
      },
      reminders: {
        where: { resolvedAt: null, type: "REACTIVATION" },
        select: {
          type: true,
          dueAt: true,
          sourceSalesOrder: {
            select: { id: true, salesOrderNo: true, acceptedAt: true },
          },
        },
        orderBy: { dueAt: "asc" },
        take: 1,
      },
    },
    orderBy: customerOrderBy(sort, direction),
    skip: offset,
    take: limit,
  }), offset === 0 ? getPrismaClient().customer.count({ where }) : Promise.resolve(null)]);
  const customerIds = items.map((item) => item.id);
  const prisma = getPrismaClient();
  const [openOpportunities, latestOrders, intervals] = customerIds.length
    ? await Promise.all([
        prisma.opportunity.findMany({
          where: { customerId: { in: customerIds }, stage: { in: OPEN_STAGES } },
          select: { customerId: true },
          distinct: ["customerId"],
        }),
        prisma.salesOrder.findMany({
          where: { status: "ACTIVE", opportunity: { customerId: { in: customerIds } } },
          select: { acceptedAt: true, opportunity: { select: { customerId: true } } },
          orderBy: { acceptedAt: "desc" },
        }),
        getRepeatOrderIntervals(),
      ])
    : [[], [], DEFAULT_REPEAT_ORDER_INTERVALS];
  const openCustomerIds = new Set(openOpportunities.map((item) => item.customerId));
  const latestOrderDates = latestOrderByCustomer(latestOrders);
  return { rows: items.map((item) => ({
    customerNo: item.customerNo,
    name: item.name,
    companyName: item.companyName ?? "",
    customerTypeName: item.customerType.name,
    leadSourceName: item.leadSource?.name ?? "",
    salesPicName: item.salesPic?.name ?? "",
    whatsapp: item.whatsapp ?? "",
    email: item.email ?? "",
    instagram: item.instagram ?? "",
    city: item.city ?? "",
    address: item.address ?? "",
    notes: item.notes ?? "",
    archivedAt: item.archivedAt,
    activityStatus: item.archivedAt
      ? "Diarsipkan"
      : CUSTOMER_ACTIVITY_LABELS[resolveCustomerActivityStatus({
          reminders: item.reminders,
          latestOrderAt: item.reminders[0]?.sourceSalesOrder?.acceptedAt ?? latestOrderDates.get(item.id) ?? null,
          intervals,
          hasOpenOpportunity: openCustomerIds.has(item.id),
        })],
    lastOrderAt: item.reminders[0]?.sourceSalesOrder?.acceptedAt ?? latestOrderDates.get(item.id) ?? null,
    opportunityCount: item._count.opportunities,
    updatedAt: item.opportunities[0]?.updatedAt ?? item.updatedAt,
  })), total };
}

export type ProspectSort = "opportunityNo" | "customer" | "city" | "createdAt";

function prospectOrderBy(sort: ProspectSort, direction: SortDirection) {
  return (
    sort === "customer"
      ? [{ customer: { name: direction } }, { id: "asc" as const }]
      : sort === "city"
        ? [{ customer: { city: { sort: direction, nulls: "last" } } }, { id: "asc" as const }]
        : [{ [sort]: direction }, { id: "asc" as const }]
  ) satisfies Prisma.OpportunityOrderByWithRelationInput[];
}

export async function getProspects({
  query,
  start,
  end,
  page,
  pageSize,
  sort,
  direction,
}: {
  query: string;
  start: Date | null;
  end: Date | null;
  page: number;
  pageSize: number;
  sort: ProspectSort;
  direction: SortDirection;
}) {
  await requireActor(CRM_VIEW_ROLES);
  const normalizedQuery = query.trim().slice(0, 80);
  const where = {
    stage: { not: "DEAL" as const },
    isRepeatOrder: false,
    customer: {
      archivedAt: null,
      ...(normalizedQuery ? {
        OR: [
          { name: { contains: normalizedQuery, mode: "insensitive" as const } },
          { companyName: { contains: normalizedQuery, mode: "insensitive" as const } },
          { customerNo: { contains: normalizedQuery, mode: "insensitive" as const } },
          { whatsapp: { contains: normalizedQuery, mode: "insensitive" as const } },
          { city: { contains: normalizedQuery, mode: "insensitive" as const } },
        ],
      } : {}),
    },
    ...(start || end ? { createdAt: { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) } } : {}),
  } satisfies Prisma.OpportunityWhereInput;
  const prisma = getPrismaClient();
  const [items, total] = await Promise.all([
    prisma.opportunity.findMany({
      where,
      select: {
        id: true, opportunityNo: true, stage: true, version: true, createdAt: true,
        _count: { select: { purchaseOrders: true, invoices: true, salesOrders: true } },
        customer: {
          select: {
            id: true, customerNo: true, name: true, companyName: true, whatsapp: true, email: true, instagram: true,
            city: true, address: true, notes: true, customerTypeId: true, leadSourceId: true, salesPicId: true, version: true,
            salesPic: { select: { id: true, name: true, isActive: true } },
          },
        },
        salesPic: { select: { name: true } },
      },
      orderBy: prospectOrderBy(sort, direction),
      ...sliceArgs(page, pageSize),
    }),
    prisma.opportunity.count({ where }),
  ]);
  return { items, total, pageCount: pageCountFor(total, pageSize) };
}

export async function getCustomerPopupDetail(customerId: string) {
  await requireActor(CRM_VIEW_ROLES);
  return getPrismaClient().customer.findUnique({
    where: { id: customerId },
    select: {
      id: true,
      customerNo: true,
      name: true,
      companyName: true,
      whatsapp: true,
      email: true,
      instagram: true,
      address: true,
      city: true,
      notes: true,
      customerType: { select: { name: true } },
      leadSource: { select: { name: true } },
      salesPic: { select: { name: true } },
      archivedAt: true,
      updatedAt: true,
      _count: { select: { opportunities: true } },
      opportunities: {
        select: {
          id: true,
          opportunityNo: true,
          title: true,
          stage: true,
          updatedAt: true,
          salesOrders: {
            select: {
              id: true,
              salesOrderNo: true,
              total: true,
              status: true,
              acceptedAt: true,
            },
            orderBy: { acceptedAt: "desc" },
            take: 3,
          },
        },
        orderBy: { updatedAt: "desc" },
        take: 6,
      },
      reminders: {
        where: { resolvedAt: null, type: "REACTIVATION" },
        select: {
          id: true,
          type: true,
          dueAt: true,
          sourceSalesOrder: {
            select: { id: true, salesOrderNo: true, acceptedAt: true, total: true },
          },
        },
        orderBy: { dueAt: "asc" },
        take: 1,
      },
    },
  });
}

export async function getCustomerDetail(customerId: string) {
  await requireActor(CRM_VIEW_ROLES);
  const prisma = getPrismaClient();
  const [customer, latestOrder, intervals] = await Promise.all([
    prisma.customer.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        customerNo: true,
        name: true,
        companyName: true,
        whatsapp: true,
        email: true,
        instagram: true,
        address: true,
        city: true,
        notes: true,
        orderReminderEnabled: true,
        customerTypeId: true,
        leadSourceId: true,
        salesPicId: true,
        customerType: { select: { id: true, name: true } },
        leadSource: { select: { id: true, name: true } },
        salesPic: { select: { id: true, name: true, isActive: true } },
        archivedAt: true,
        version: true,
        updatedAt: true,
        whatsappConversations: {
          select: { id: true, unreadCount: true, lastMessageAt: true, lastMessagePreview: true, account: { select: { status: true } } },
          orderBy: { lastMessageAt: "desc" },
          take: 1,
        },
        opportunities: {
          select: {
            id: true,
            opportunityNo: true,
            title: true,
            stage: true,
          },
          orderBy: { updatedAt: "desc" },
        },
        reminders: {
          where: { resolvedAt: null, type: "REACTIVATION" },
          select: {
            id: true,
            type: true,
            dueAt: true,
            sourceSalesOrder: {
              select: { id: true, salesOrderNo: true, acceptedAt: true, total: true },
            },
          },
          orderBy: { dueAt: "asc" },
          take: 1,
        },
      },
    }),
    prisma.salesOrder.findFirst({
      where: { status: "ACTIVE", opportunity: { customerId } },
      select: { acceptedAt: true },
      orderBy: { acceptedAt: "desc" },
    }),
    getRepeatOrderIntervals(),
  ]);
  if (!customer) return null;
  return { ...customer, latestOrderAt: latestOrder?.acceptedAt ?? null, repeatOrderIntervals: intervals };
}

export type CustomerCommunicationFilter = "all" | "COMMUNICATION" | "INTERNAL_NOTE" | "SYSTEM" | "WHATSAPP" | "INSTAGRAM" | "PHONE" | "EMAIL" | "MEETING" | "OTHER";
export type CustomerOrderStatus = "all" | "ACTIVE" | "CANCELLED";

export async function getCustomerOrderSummary(customerId: string) {
  await requireActor(CRM_VIEW_ROLES);
  const where = { opportunity: { customerId }, status: { not: "CANCELLED" } } satisfies Prisma.SalesOrderWhereInput;
  const prisma = getPrismaClient();
  const [aggregate, activeOrderCount, latestOrder] = await Promise.all([
    prisma.salesOrder.aggregate({ where, _count: true, _sum: { total: true } }),
    prisma.salesOrder.count({ where: { ...where, status: "ACTIVE" } }),
    prisma.salesOrder.findFirst({ where, select: { acceptedAt: true }, orderBy: { acceptedAt: "desc" } }),
  ]);
  return { totalOrderCount: aggregate._count, totalTransaction: aggregate._sum.total ?? 0, activeOrderCount, latestOrder };
}

export async function getCustomerCommunicationHistory({ customerId, query, filter, page, pageSize }: {
  customerId: string; query: string; filter: CustomerCommunicationFilter; page: number; pageSize: number;
}) {
  await requireActor(CRM_VIEW_ROLES);
  const normalizedQuery = query.trim().slice(0, 80);
  const where = {
    customerId,
    ...(filter === "all" ? {} : ["COMMUNICATION", "INTERNAL_NOTE", "SYSTEM"].includes(filter)
      ? { kind: filter as "COMMUNICATION" | "INTERNAL_NOTE" | "SYSTEM" }
      : { channel: filter as "WHATSAPP" | "INSTAGRAM" | "PHONE" | "EMAIL" | "MEETING" | "OTHER" }),
    ...(normalizedQuery ? { OR: [
      { content: { contains: normalizedQuery, mode: "insensitive" as const } },
      { author: { name: { contains: normalizedQuery, mode: "insensitive" as const } } },
      { opportunity: { is: { OR: [
        { opportunityNo: { contains: normalizedQuery, mode: "insensitive" as const } },
        { title: { contains: normalizedQuery, mode: "insensitive" as const } },
      ] } } },
    ] } : {}),
  } satisfies Prisma.CommunicationActivityWhereInput;
  const prisma = getPrismaClient();
  const [items, total] = await Promise.all([
    prisma.communicationActivity.findMany({ where, select: communicationActivitySelect, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], ...sliceArgs(page, pageSize) }),
    prisma.communicationActivity.count({ where }),
  ]);
  return { items, total, pageCount: pageCountFor(total, pageSize) };
}

export async function getCustomerSalesOrders({ customerId, query, status, start, end, page, pageSize }: {
  customerId: string; query: string; status: CustomerOrderStatus; start: Date | null; end: Date | null; page: number; pageSize: number;
}) {
  await requireActor(CRM_VIEW_ROLES);
  const normalizedQuery = query.trim().slice(0, 80);
  const where = {
    opportunity: { customerId },
    ...(status !== "all" ? { status } : {}),
    ...(start && end ? { acceptedAt: { gte: start, lt: end } } : {}),
    ...(normalizedQuery ? { OR: [
      { salesOrderNo: { contains: normalizedQuery, mode: "insensitive" as const } },
      { purchaseOrderNo: { contains: normalizedQuery, mode: "insensitive" as const } },
      { invoiceNo: { contains: normalizedQuery, mode: "insensitive" as const } },
      { opportunity: { is: { OR: [
        { opportunityNo: { contains: normalizedQuery, mode: "insensitive" as const } },
        { title: { contains: normalizedQuery, mode: "insensitive" as const } },
      ] } } },
      { items: { some: { OR: [
        { description: { contains: normalizedQuery, mode: "insensitive" as const } },
        { productName: { contains: normalizedQuery, mode: "insensitive" as const } },
      ] } } },
    ] } : {}),
  } satisfies Prisma.SalesOrderWhereInput;
  const prisma = getPrismaClient();
  const [items, total] = await Promise.all([
    prisma.salesOrder.findMany({ where, select: { id: true, salesOrderNo: true, purchaseOrderNo: true, invoiceNo: true, status: true, total: true, acceptedAt: true, opportunity: { select: { id: true, opportunityNo: true, title: true } }, items: { select: { id: true, description: true, quantity: true, position: true }, orderBy: { position: "asc" } } }, orderBy: { acceptedAt: "desc" }, ...sliceArgs(page, pageSize) }),
    prisma.salesOrder.count({ where }),
  ]);
  return { items, total, pageCount: pageCountFor(total, pageSize) };
}

export async function getCustomerOpportunities({ customerId, query, stage, page, pageSize }: {
  customerId: string; query: string; stage: OpportunityStage | "all"; page: number; pageSize: number;
}) {
  await requireActor(CRM_VIEW_ROLES);
  const normalizedQuery = query.trim().slice(0, 80);
  const where = {
    customerId,
    ...(stage === "all" ? {} : { stage }),
    ...(normalizedQuery ? { OR: [
      { opportunityNo: { contains: normalizedQuery, mode: "insensitive" as const } },
      { title: { contains: normalizedQuery, mode: "insensitive" as const } },
    ] } : {}),
  } satisfies Prisma.OpportunityWhereInput;
  const prisma = getPrismaClient();
  const [items, total] = await Promise.all([
    prisma.opportunity.findMany({ where, select: { id: true, opportunityNo: true, title: true, stage: true, updatedAt: true }, orderBy: { updatedAt: "desc" }, ...sliceArgs(page, pageSize) }),
    prisma.opportunity.count({ where }),
  ]);
  return { items, total, pageCount: pageCountFor(total, pageSize) };
}

export const getOpportunityDetail = cache(async function getOpportunityDetail(opportunityId: string) {
  await requireActor(CRM_VIEW_ROLES);
  return getPrismaClient().opportunity.findUnique({
    relationLoadStrategy: "join",
    where: { id: opportunityId },
    select: {
      id: true,
      opportunityNo: true,
      title: true,
      stage: true,
      leadSourceId: true,
      salesPicId: true,
      productName: true,
      garmentType: true,
      productCategoryId: true,
      needPurpose: true,
      specification: true,
      lastContactedAt: true,
      nextAction: true,
      nextActionAt: true,
      cancelReason: true,
      version: true,
      createdAt: true,
      updatedAt: true,
      customer: {
        select: {
          id: true,
          customerNo: true,
          poCustomerCode: true,
          name: true,
          companyName: true,
          whatsapp: true,
          email: true,
          instagram: true,
          address: true,
          archivedAt: true,
        },
      },
      leadSource: { select: { id: true, name: true } },
      salesPic: { select: { id: true, name: true, isActive: true } },
      purchaseOrders: {
        select: {
          id: true,
          purchaseOrderNo: true,
          namaPO: true,
          namaPOPenjahit: true,
          customerReference: true,
          revision: true,
          status: true,
          garmentType: true,
          productCategoryId: true,
          productCategory: { select: { name: true } },
          productName: true,
          instansi: true,
          pola: true,
          material: true,
          color: true,
          baseColor: true,
          variationColor: true,
          decorationMethod: true,
          decorationMethods: true,
          orderDate: true,
          sampleSize: true,
          designNotes: true,
          notes: true,
          deadline: true,
          agreedAt: true,
          designSentAt: true,
          designSentBy: { select: { name: true } },
          customerConfirmedAt: true,
          customerConfirmedBy: { select: { name: true } },
          version: true,
          createdAt: true,
          createdBy: { select: { name: true } },
          items: { select: { id: true, position: true, name: true, pola: true, material: true, baseColor: true, variationColor: true, productCategoryId: true, garmentType: true, decorationMethods: true, designNotes: true, deadline: true, penjahitDeadline: true, sampleQty: true, sampleSize: true, sampleSleeve: true, sampleName: true, rosterExtraLabel: true, penjahitDesignPath: true, penjahitDesignName: true, designs: { select: { id: true, originalName: true }, orderBy: { position: "asc" } } }, orderBy: { position: "asc" } },
          sizes: { select: { id: true, position: true, itemId: true, sizeId: true, size: true, sleeveLength: true, quantity: true }, orderBy: { position: "asc" } },
          rosterEntries: { select: { id: true, position: true, itemId: true, memberId: true, name: true, jabatan: true, sizeId: true, size: true, sleeveLength: true }, orderBy: { position: "asc" } },
          attachments: { select: { id: true, originalName: true, contentType: true, sizeBytes: true, kind: true, caption: true }, orderBy: { createdAt: "asc" } },
          // Desain diunggah per produk, jadi statusnya dihitung dari revisi tiap produk.
          // Attachments ikut diambil untuk menampilkan gambar desain customer di form Edit PO.
          designTask: {
            select: {
              id: true,
              deadline: true,
              revisions: {
                orderBy: [{ revision: "desc" }, { createdAt: "desc" }],
                select: { itemId: true, revision: true, attachments: { select: { id: true, originalName: true }, orderBy: { createdAt: "asc" } } },
              },
            },
          },
          depositRequired: true,
          deposit: { select: { amount: true, paidAt: true, paymentMethodId: true, reference: true, note: true, proofFileName: true, proofMimeType: true, paymentMethod: { select: { name: true } } } },
        },
        orderBy: { revision: "desc" },
      },
      invoices: {
        select: {
          id: true,
          invoiceNo: true,
          revision: true,
          status: true,
          discountType: true,
          discountValue: true,
          discountNominal: true,
          subtotal: true,
          totalDiscount: true,
          taxPercent: true,
          taxAmount: true,
          totalProfit: true,
          total: true,
          issuedAt: true,
          dueAt: true,
          notes: true,
          snapshotPaymentMethodLabel: true,
          purchaseOrderId: true,
          version: true,
          createdAt: true,
          items: {
            select: {
              id: true, position: true, purchaseOrderItemId: true, productName: true, size: true, sleeveLength: true, description: true, quantity: true,
              unitPrice: true, grossAmount: true, discountType: true, discountPercent: true, discountCapAmount: true,
              discountAmount: true, profitPercent: true, profitAmount: true, total: true, subtotal: true,
              addons: { select: { label: true, description: true, unitAmount: true, qty: true }, orderBy: { position: "asc" } },
            },
            orderBy: { position: "asc" },
          },
          addons: { select: { label: true, description: true, unitAmount: true, qty: true }, orderBy: { position: "asc" } },
          salesOrder: {
            select: {
              id: true,
              salesOrderNo: true,
              status: true,
              payment: {
                select: {
                  kind: true,
                  initialAmount: true,
                  initialDueAt: true,
                  transactions: { where: { status: "ACTIVE", paymentTermId: null, isDeposit: false }, select: { id: true, amount: true } },
                  terms: {
                    orderBy: { position: "asc" },
                    select: { position: true, amount: true, dueAt: true, transactions: { where: { status: "ACTIVE" }, orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }], select: { id: true } } },
                  },
                },
              },
            },
          },
          // Prefill jadwal pembayaran pada form invoice (draft & revisi).
          pendingPayment: {
            select: {
              kind: true,
              initialValueType: true,
              initialValue: true,
              initialAmount: true,
              initialDueAt: true,
              terms: { select: { position: true, valueType: true, value: true, amount: true, dueAt: true }, orderBy: { position: "asc" } },
            },
          },
        },
        orderBy: { revision: "desc" },
      },
      salesOrders: {
        select: {
          id: true,
          salesOrderNo: true,
          status: true,
          total: true,
          createdAt: true,
          cancelReason: true,
          payment: { select: { kind: true, initialAmount: true, outstandingAmount: true } },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });
});

export async function getPurchaseOrderNoPreview(customer: { id: string; name: string; poCustomerCode: string | null }) {
  const prisma = getPrismaClient();
  const brand = await resolveRequestBrand();
  const base = customer.poCustomerCode ?? purchaseOrderCustomerCodeBase(customer.name);
  let code = base;
  for (let suffix = 0; ; suffix += 1) {
    const used = await prisma.customer.findUnique(allBrands({ where: { poCustomerCode: code }, select: { id: true } }));
    if (!used || used.id === customer.id) break;
    code = `${base}${suffix + 1}`;
  }
  const ordinal = await prisma.purchaseOrder.count({ where: { opportunity: { customerId: customer.id }, revision: 1 } }) + 1;
  return formatPurchaseOrderNo(code, ordinal, new Date(), brand);
}

export const COMMUNICATION_PAGE_SIZE = 25;

const communicationActivitySelect = {
  id: true,
  kind: true,
  channel: true,
  direction: true,
  systemEvent: true,
  content: true,
  metadata: true,
  occurredAt: true,
  createdAt: true,
  author: { select: { name: true, role: true } },
  opportunity: { select: { id: true, opportunityNo: true, title: true, stage: true } },
} satisfies Prisma.CommunicationActivitySelect;

export type CommunicationTimelineItem = Prisma.CommunicationActivityGetPayload<{
  select: typeof communicationActivitySelect;
}>;

export async function getCommunicationTimeline({
  customerId,
  opportunityId,
  page,
}: {
  customerId?: string;
  opportunityId?: string;
  page: number;
}) {
  await requireActor(CRM_VIEW_ROLES);
  if (!customerId && !opportunityId) throw new Error("Timeline membutuhkan customer atau peluang.");
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const where = {
    ...(customerId ? { customerId } : {}),
    ...(opportunityId ? { opportunityId } : {}),
  } satisfies Prisma.CommunicationActivityWhereInput;
  const prisma = getPrismaClient();
  const [items, total] = await Promise.all([
    prisma.communicationActivity.findMany({
      where,
      select: communicationActivitySelect,
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      skip: (safePage - 1) * COMMUNICATION_PAGE_SIZE,
      take: COMMUNICATION_PAGE_SIZE,
    }),
    prisma.communicationActivity.count({ where }),
  ]);

  return {
    items,
    total,
    page: safePage,
    pageCount: Math.max(1, Math.ceil(total / COMMUNICATION_PAGE_SIZE)),
  };
}

export const DOCUMENT_HISTORY_PAGE_SIZE = 20;

export type DocumentHistoryKind = "PO" | "INVOICE";

export type OpportunityDocumentOption = {
  id: string;
  kind: DocumentHistoryKind;
  label: string;
};

export type OpportunityDocumentHistoryItem = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  changedFields: string[];
  diff: AuditDiffEntry[];
  occurredAt: Date;
  actor: { name: string; role: AppRole };
  documentLabel: string;
  documentKind: DocumentHistoryKind;
};

function documentRevisionText(revision: number) {
  return revision <= 1 ? "Dokumen awal" : `Revisi ${revision - 1}`;
}

/**
 * Riwayat revisi dokumen (PO & Invoice) milik satu peluang, dibaca dari
 * AuditEvent. Diff sebelum→sesudah hanya tersedia untuk entri baru; entri lama
 * tetap tampil lewat daftar `changedFields`.
 */
export async function getOpportunityDocumentHistory({
  opportunityId,
  page,
  documentId,
}: {
  opportunityId: string;
  page: number;
  documentId?: string | null;
}) {
  await requireActor(CRM_VIEW_ROLES);
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const prisma = getPrismaClient();
  const [purchaseOrders, invoices] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where: { opportunityId },
      select: { id: true, purchaseOrderNo: true, revision: true },
      orderBy: [{ revision: "desc" }],
    }),
    prisma.invoice.findMany({
      where: { opportunityId },
      select: { id: true, invoiceNo: true, revision: true },
      orderBy: [{ revision: "desc" }],
    }),
  ]);

  const documents: OpportunityDocumentOption[] = [
    ...purchaseOrders.map((item) => ({
      id: item.id,
      kind: "PO" as const,
      label: `PO ${item.purchaseOrderNo} · ${documentRevisionText(item.revision)}`,
    })),
    ...invoices.map((item) => ({
      id: item.id,
      kind: "INVOICE" as const,
      label: `Invoice ${item.invoiceNo} · ${documentRevisionText(item.revision)}`,
    })),
  ];
  const documentById = new Map(documents.map((item) => [item.id, item]));
  const selected = documentId ? documentById.get(documentId) ?? null : null;

  if (!documents.length) {
    return { items: [] as OpportunityDocumentHistoryItem[], total: 0, page: 1, pageCount: 1, documents, documentId: null };
  }

  const where = {
    entityType: { in: ["PurchaseOrder", "Invoice"] },
    entityId: { in: selected ? [selected.id] : documents.map((item) => item.id) },
  } satisfies Prisma.AuditEventWhereInput;

  const [rows, total] = await Promise.all([
    prisma.auditEvent.findMany({
      where,
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        changedFields: true,
        metadata: true,
        createdAt: true,
        actor: { select: { name: true, role: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (safePage - 1) * DOCUMENT_HISTORY_PAGE_SIZE,
      take: DOCUMENT_HISTORY_PAGE_SIZE,
    }),
    prisma.auditEvent.count({ where }),
  ]);

  return {
    items: rows.map((row) => {
      const document = documentById.get(row.entityId);
      return {
        id: row.id,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        changedFields: row.changedFields,
        diff: readAuditDiff(row.metadata),
        occurredAt: row.createdAt,
        actor: row.actor,
        documentLabel: document?.label ?? "Dokumen",
        documentKind: document?.kind ?? (row.entityType === "Invoice" ? "INVOICE" : "PO"),
      };
    }),
    total,
    page: safePage,
    pageCount: Math.max(1, Math.ceil(total / DOCUMENT_HISTORY_PAGE_SIZE)),
    documents,
    documentId: selected?.id ?? null,
  };
}

function jakartaDayBounds(reference = new Date()) {
  const shifted = new Date(reference.getTime() + 7 * 60 * 60 * 1000);
  const start = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - 7 * 60 * 60 * 1000);
  const tomorrow = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const dayAfterTomorrow = new Date(tomorrow.getTime() + 24 * 60 * 60 * 1000);
  return { start, tomorrow, dayAfterTomorrow };
}

async function countFollowUpBadge(actorId: string, actorRole: string, brand: Brand) {
  const { tomorrow } = jakartaDayBounds();
  return brandScopedClient(getPrismaClient(), brand).opportunity.count({
    where: {
      stage: { in: ["LEAD_BARU", "FOLLOW_UP", "NEGOSIASI"] },
      nextActionAt: { lt: tomorrow },
      customer: { archivedAt: null },
      ...(actorRole === "ADMIN_CUSTOMER" ? { salesPicId: actorId } : {}),
    },
  });
}

export async function getFollowUpBadgeCount() {
  const actor = await requireActor(CRM_VIEW_ROLES);
  const brand = await resolveRequestBrand();
  const cached = unstable_cache(
    () => countFollowUpBadge(actor.id, actor.role, brand),
    ["follow-up-badge", actor.id, actor.role, brand],
    { tags: ["badge-counts"], revalidate: 30 },
  );
  return cached();
}

export { getDashboardFullAnalyticsData, type FullDashboardData, type DashboardQueryParams } from "@/lib/crm/dashboard-data";

export async function getSalesDashboardData() {
  const actor = await requireActor(DASHBOARD_ROLES);
  const prisma = getPrismaClient();
  const canViewFinancialData = hasRole(actor.role, FINANCE_ROLES);
  const documentPreviewLimit = 5;
  const { start, tomorrow } = jakartaDayBounds();
  const shifted = new Date(start.getTime() + 7 * 60 * 60 * 1000);
  const monthStart = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - 7 * 60 * 60 * 1000);
  const nextMonth = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) - 7 * 60 * 60 * 1000);
  const openStages: OpportunityStage[] = ["LEAD_BARU", "FOLLOW_UP", "NEGOSIASI"];
  // 13 query dalam satu Promise.all berebut pool (max 10) dengan RTT ±500ms
  // ke pooler Sydney: 8 query antre per request, 2 request bersamaan (RSC +
  // polling SWR 30 dtk) langsung memicu "timeout exceeded when trying to
  // connect" dari pg-pool. Dipecah 5 + 4 + 4 berurutan agar checkout
  // bersamaan tidak pernah melebihi pool.
  const [stageGroups, dealRevenue, overdue, dueToday, urgentActions] = await Promise.all([
    prisma.opportunity.groupBy({ by: ["stage"], where: { customer: { archivedAt: null } }, orderBy: { stage: "asc" }, _count: true }),
    canViewFinancialData ? prisma.salesOrder.aggregate({ where: { status: "ACTIVE", acceptedAt: { gte: monthStart, lt: nextMonth } }, _sum: { total: true } }) : null,
    prisma.opportunity.count({ where: { stage: { in: openStages }, nextActionAt: { lt: start }, customer: { archivedAt: null } } }),
    prisma.opportunity.count({ where: { stage: { in: openStages }, nextActionAt: { gte: start, lt: tomorrow }, customer: { archivedAt: null } } }),
    prisma.opportunity.findMany({
      where: { stage: { in: openStages }, nextActionAt: { not: null }, customer: { archivedAt: null } },
      select: { id: true, title: true, nextAction: true, nextActionAt: true, stage: true, customer: { select: { name: true } } },
      orderBy: { nextActionAt: "asc" },
      take: 5,
    }),
  ]);
  const [latestPurchaseOrders, latestInvoices, monthMoneyIn, activeOutstanding] = await Promise.all([
    prisma.purchaseOrder.findMany({
      select: {
        id: true,
        opportunityId: true,
        purchaseOrderNo: true,
        productName: true,
        status: true,
        deadline: true,
        createdAt: true,
        opportunity: {
          select: {
            customer: { select: { name: true, companyName: true } },
          },
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: documentPreviewLimit,
    }),
    prisma.invoice.findMany({
      select: {
        id: true,
        opportunityId: true,
        invoiceNo: true,
        snapshotCustomerName: true,
        snapshotCompanyName: true,
        status: true,
        total: true,
        dueAt: true,
        createdAt: true,
        purchaseOrder: { select: { purchaseOrderNo: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: documentPreviewLimit,
    }),
    canViewFinancialData
      ? prisma.paymentTransaction.aggregate({
          where: {
            status: "ACTIVE",
            paidAt: { gte: monthStart, lt: nextMonth },
            payment: { salesOrder: { status: "ACTIVE" } },
          },
          _sum: { amount: true },
          _count: true,
        })
      : null,
    canViewFinancialData
      ? prisma.dealPayment.aggregate({
          where: { salesOrder: { status: "ACTIVE" }, outstandingAmount: { gt: 0 } },
          _sum: { outstandingAmount: true },
          _count: true,
      })
      : null,
  ]);
  const [monthOrders, newCustomerCount, activeProductionCount, overdueProductionCount] = await Promise.all([
    canViewFinancialData
      ? prisma.salesOrder.findMany({
          where: { status: "ACTIVE", acceptedAt: { gte: monthStart, lt: nextMonth } },
          select: {
            total: true,
            opportunity: { select: { customerId: true } },
            cost: { select: { kain: true, zipper: true, jahit: true, pres: true, dtfPlastisol: true, bordir: true, lainnya: true } },
          },
        })
      : [],
    prisma.customer.count({ where: { createdAt: { gte: monthStart, lt: nextMonth }, archivedAt: null } }),
    prisma.productionWorkOrder.count({ where: { status: "ACTIVE" } }),
    prisma.productionWorkOrder.count({ where: { status: "ACTIVE", deadline: { lt: start } } }),
  ]);
  const stageCounts = Object.fromEntries(
    stageGroups.map((group) => [group.stage, group._count]),
  ) as Partial<Record<OpportunityStage, number>>;
  const totalLeadCount = Object.values(stageCounts).reduce(
    (total, count) => total + count,
    0,
  );
  const dealCount = stageCounts.DEAL ?? 0;
  const monthCustomerIds = [...new Set(monthOrders.map((order) => order.opportunity.customerId))];
  const customerOrderHistory = monthCustomerIds.length
    ? await prisma.salesOrder.findMany({
        where: { status: "ACTIVE", opportunity: { customerId: { in: monthCustomerIds } } },
        select: { opportunity: { select: { customerId: true } } },
      })
    : [];
  const customerOrderCounts = customerOrderHistory.reduce((counts, order) => {
    counts.set(order.opportunity.customerId, (counts.get(order.opportunity.customerId) ?? 0) + 1);
    return counts;
  }, new Map<string, number>());
  const repeatCustomerCount = monthCustomerIds.filter((id) => (customerOrderCounts.get(id) ?? 0) > 1).length;
  const costFields = ["kain", "zipper", "jahit", "pres", "dtfPlastisol", "bordir", "lainnya"] as const;
  const costedOrders = monthOrders.filter((order) => {
    const cost = order.cost;
    return cost && costFields.every((field) => cost[field] !== null);
  });
  const costedRevenue = costedOrders.reduce((total, order) => total.plus(order.total), new Prisma.Decimal(0));
  const grossProfit = costedOrders.reduce((total, order) => {
    const cost = order.cost;
    if (!cost) return total;
    return total.plus(order.total).sub(costFields.reduce((sum, field) => sum.plus(cost[field] ?? 0), new Prisma.Decimal(0)));
  }, new Prisma.Decimal(0));

  return {
    canViewFinancialData,
    stageCounts,
    totalLeadCount,
    dealCount,
    conversionRate: calculateConversionRate(dealCount, totalLeadCount),
    dealRevenue: dealRevenue?._sum.total?.toString() ?? null,
    businessKpis: canViewFinancialData ? {
      orderCount: monthOrders.length,
      averageOrderValue: monthOrders.length ? (dealRevenue?._sum.total ?? new Prisma.Decimal(0)).div(monthOrders.length).toString() : "0",
      newCustomerCount,
      repeatCustomerCount,
      repeatRate: monthCustomerIds.length ? repeatCustomerCount / monthCustomerIds.length : 0,
      grossMargin: costedRevenue.isZero() ? null : grossProfit.div(costedRevenue).toNumber(),
      costedOrderCount: costedOrders.length,
      activeProductionCount,
      overdueProductionCount,
    } : null,
    overdue,
    dueToday,
    urgentActions,
    latestPurchaseOrders: latestPurchaseOrders.map((item) => ({
      id: item.id,
      opportunityId: item.opportunityId,
      purchaseOrderNo: item.purchaseOrderNo,
      customerName: item.opportunity.customer.companyName ?? item.opportunity.customer.name,
      productName: item.productName,
      status: item.status,
      createdAt: item.createdAt.toISOString(),
      deadline: item.deadline?.toISOString() ?? null,
    })),
    latestInvoices: latestInvoices.map((item) => ({
      id: item.id,
      opportunityId: item.opportunityId,
      invoiceNo: item.invoiceNo,
      purchaseOrderNo: item.purchaseOrder.purchaseOrderNo,
      customerName: item.snapshotCompanyName ?? item.snapshotCustomerName,
      status: item.status,
      total: item.total.toString(),
      createdAt: item.createdAt.toISOString(),
      dueAt: item.dueAt?.toISOString() ?? null,
    })),
    financeSummary: monthMoneyIn && activeOutstanding
      ? {
          moneyInThisMonth: monthMoneyIn._sum.amount?.toString() ?? "0",
          transactionCountThisMonth: monthMoneyIn._count,
          outstandingAmount: activeOutstanding._sum.outstandingAmount?.toString() ?? "0",
          outstandingOrderCount: activeOutstanding._count,
        }
      : null,
  };
}

type LeadSourceRevenueQueryRow = {
  sourceId: string | null;
  sourceName: string;
  leadCount: number;
  dealCount: number;
  revenue: string;
};

type OrderCategoryQueryRow = {
  category: "JERSEY" | "NON_JERSEY" | "AKSESORI" | null;
  orderCount: number;
};

type CustomerCategoryQueryRow = {
  categoryName: string;
  orderCount: number;
};

type TopCustomerQueryRow = {
  customerName: string;
  orderCount: number;
};

type AnalyticsReportParams = {
  mode?: string | string[];
  from?: string | string[];
  to?: string | string[];
};

function parseAnalyticsReportParams(params: AnalyticsReportParams) {
  const mode = parseAnalyticsReportMode(params.mode);
  const range = parseAnalyticsDateRange(params.from, params.to);

  return {
    mode,
    range,
    start: mode === "range" ? range.start : null,
    end: mode === "range" ? range.end : null,
  };
}

function analyticsReportLabel(mode: AnalyticsReportMode, label: string) {
  return mode === "all" ? "Seluruh waktu" : label;
}

export async function getLeadSourceRevenueData(params: AnalyticsReportParams) {
  await requireActor(ANALYTICS_ROLES);
  const report = parseAnalyticsReportParams(params);
  const prisma = getPrismaClient();
  const brand = await resolveRequestBrand();
  const leadDateCondition = report.start && report.end
    ? Prisma.sql`WHERE o."createdAt" >= ${report.start} AND o."createdAt" < ${report.end} AND o."brand" = ${brand}::"Brand"`
    : Prisma.sql`WHERE o."brand" = ${brand}::"Brand"`;
  const orderDateCondition = report.start && report.end
    ? Prisma.sql`AND so."acceptedAt" >= ${report.start} AND so."acceptedAt" < ${report.end} AND so."brand" = ${brand}::"Brand"`
    : Prisma.sql`AND so."brand" = ${brand}::"Brand"`;

  const [rows, categoryRows, customerCategoryRows, topCustomers] = await Promise.all([
    prisma.$queryRaw<LeadSourceRevenueQueryRow[]>(Prisma.sql`
    WITH lead_totals AS (
      SELECT
        o."leadSourceId",
        COUNT(*)::int AS "leadCount"
      FROM "Opportunity" o
      ${leadDateCondition}
      GROUP BY o."leadSourceId"
    ),
    deal_totals AS (
      SELECT
        o."leadSourceId",
        COUNT(DISTINCT so."opportunityId")::int AS "dealCount",
        COALESCE(SUM(so."total"), 0) AS revenue
      FROM "SalesOrder" so
      INNER JOIN "Opportunity" o ON o.id = so."opportunityId"
      WHERE so."status" = 'ACTIVE'
      ${orderDateCondition}
      GROUP BY o."leadSourceId"
    ),
    source_rows AS (
      SELECT ls.id AS "sourceId", ls.name AS "sourceName"
      FROM "LeadSource" ls
      UNION ALL
      SELECT NULL::text AS "sourceId", 'Belum ditentukan' AS "sourceName"
      WHERE EXISTS (SELECT 1 FROM lead_totals WHERE "leadSourceId" IS NULL)
         OR EXISTS (SELECT 1 FROM deal_totals WHERE "leadSourceId" IS NULL)
    )
    SELECT
      sr."sourceId",
      sr."sourceName",
      COALESCE(lt."leadCount", 0)::int AS "leadCount",
      COALESCE(dt."dealCount", 0)::int AS "dealCount",
      COALESCE(dt.revenue, 0)::text AS revenue
    FROM source_rows sr
    LEFT JOIN lead_totals lt ON lt."leadSourceId" IS NOT DISTINCT FROM sr."sourceId"
    LEFT JOIN deal_totals dt ON dt."leadSourceId" IS NOT DISTINCT FROM sr."sourceId"
    ORDER BY COALESCE(dt.revenue, 0) DESC, COALESCE(lt."leadCount", 0) DESC, sr."sourceName" ASC
    `),
    prisma.$queryRaw<OrderCategoryQueryRow[]>(Prisma.sql`
      SELECT po."garmentType"::text AS category, COUNT(*)::int AS "orderCount"
      FROM "SalesOrder" so
      INNER JOIN "PurchaseOrder" po ON po.id = so."purchaseOrderId"
      WHERE so."status" = 'ACTIVE'
      ${orderDateCondition}
      GROUP BY po."garmentType"
      ORDER BY "orderCount" DESC, category ASC NULLS LAST
    `),
    prisma.$queryRaw<CustomerCategoryQueryRow[]>(Prisma.sql`
      SELECT ct.name AS "categoryName", COUNT(*)::int AS "orderCount"
      FROM "SalesOrder" so
      INNER JOIN "Opportunity" o ON o.id = so."opportunityId"
      INNER JOIN "Customer" c ON c.id = o."customerId"
      INNER JOIN "CustomerType" ct ON ct.id = c."customerTypeId"
      WHERE so."status" = 'ACTIVE'
      ${orderDateCondition}
      GROUP BY ct.id, ct.name
      ORDER BY "orderCount" DESC, "categoryName" ASC
    `),
    prisma.$queryRaw<TopCustomerQueryRow[]>(Prisma.sql`
      SELECT COALESCE(c."companyName", c.name) AS "customerName", COUNT(*)::int AS "orderCount"
      FROM "SalesOrder" so
      INNER JOIN "Opportunity" o ON o.id = so."opportunityId"
      INNER JOIN "Customer" c ON c.id = o."customerId"
      WHERE so."status" = 'ACTIVE'
      ${orderDateCondition}
      GROUP BY c.id, c."companyName", c.name
      ORDER BY "orderCount" DESC, "customerName" ASC
      LIMIT 10
    `),
  ]);

  const totals = rows.reduce(
    (result, row) => ({
      leadCount: result.leadCount + row.leadCount,
      dealCount: result.dealCount + row.dealCount,
      revenue: result.revenue.plus(row.revenue),
    }),
    { leadCount: 0, dealCount: 0, revenue: new Prisma.Decimal(0) },
  );

  return {
    mode: report.mode,
    range: {
      from: report.range.from,
      to: report.range.to,
      label: report.range.label,
    },
    periodLabel: analyticsReportLabel(report.mode, report.range.label),
    rows,
    categoryRows: categoryRows.map((row) => ({
      category: row.category === "JERSEY" ? "Jersey" : row.category === "NON_JERSEY" ? "Non-jersey" : row.category === "AKSESORI" ? "Aksesoris" : "Belum ditentukan",
      orderCount: row.orderCount,
    })),
    customerCategoryRows,
    topCustomers,
    totals: {
      leadCount: totals.leadCount,
      dealCount: totals.dealCount,
      revenue: totals.revenue.toString(),
    },
  };
}

type AnalyticsProductRow = {
  productName: string;
  orderCount: number;
  quantity: number;
  revenue: string;
  hpp: string;
  costedOrderCount: number;
};

type AnalyticsCustomerRow = {
  customerName: string;
  orderCount: number;
  revenue: string;
};

type AnalyticsPicRow = {
  picName: string;
  leadCount: number;
  dealCount: number;
  revenue: string;
};

export async function getAnalyticsOverviewData(params: AnalyticsReportParams) {
  await requireActor(ANALYTICS_ROLES);
  const report = parseAnalyticsReportParams(params);
  const prisma = getPrismaClient();
  const brand = await resolveRequestBrand();
  const opportunityWhere = report.start && report.end ? { createdAt: { gte: report.start, lt: report.end } } : {};
  const orderWhere = report.start && report.end ? { status: "ACTIVE" as const, acceptedAt: { gte: report.start, lt: report.end } } : { status: "ACTIVE" as const };
  const activityWhere = report.start && report.end ? { occurredAt: { gte: report.start, lt: report.end } } : {};
  const orderDateCondition = report.start && report.end
    ? Prisma.sql`AND so."acceptedAt" >= ${report.start} AND so."acceptedAt" < ${report.end} AND so."brand" = ${brand}::"Brand"`
    : Prisma.sql`AND so."brand" = ${brand}::"Brand"`;

  const [leadCount, chatCount, followUpCount, negotiationCount, quotationCount, dpCount, orderCount, paidOrderCount, productRows, customerRows, picRows, overdueFollowUps, dueTodayFollowUps] = await Promise.all([
    prisma.opportunity.count({ where: opportunityWhere }),
    prisma.communicationActivity.groupBy({ by: ["opportunityId"], where: { ...activityWhere, kind: "COMMUNICATION", opportunityId: { not: null } }, _count: true }).then((rows) => rows.length),
    prisma.opportunity.count({ where: { ...opportunityWhere, stage: { in: ["FOLLOW_UP", "NEGOSIASI", "DEAL"] } } }),
    prisma.opportunity.count({ where: { ...opportunityWhere, stage: { in: ["NEGOSIASI", "DEAL"] } } }),
    prisma.purchaseOrder.count({ where: report.start && report.end ? { createdAt: { gte: report.start, lt: report.end } } : {} }),
    prisma.dealPayment.count({ where: report.start && report.end ? { paidAt: { gte: report.start, lt: report.end }, kind: "DP" } : { kind: "DP" } }),
    prisma.salesOrder.count({ where: orderWhere }),
    prisma.dealPayment.count({ where: { ...((report.start && report.end) ? { salesOrder: { ...orderWhere } } : { salesOrder: orderWhere }), outstandingAmount: { lte: 0 } } }),
    prisma.$queryRaw<AnalyticsProductRow[]>(Prisma.sql`
      SELECT
        po."productName" AS "productName",
        COUNT(DISTINCT so.id)::int AS "orderCount",
        COALESCE(SUM(items.quantity), 0)::int AS quantity,
        COALESCE(SUM(so.total), 0)::text AS revenue,
        COALESCE(SUM(CASE WHEN cost.kain IS NOT NULL AND cost.zipper IS NOT NULL AND cost.jahit IS NOT NULL AND cost.pres IS NOT NULL AND cost."dtfPlastisol" IS NOT NULL AND cost.bordir IS NOT NULL AND cost.lainnya IS NOT NULL THEN cost.kain + cost.zipper + cost.jahit + cost.pres + cost."dtfPlastisol" + cost.bordir + cost.lainnya ELSE 0 END), 0)::text AS hpp,
        COUNT(*) FILTER (WHERE cost.kain IS NOT NULL AND cost.zipper IS NOT NULL AND cost.jahit IS NOT NULL AND cost.pres IS NOT NULL AND cost."dtfPlastisol" IS NOT NULL AND cost.bordir IS NOT NULL AND cost.lainnya IS NOT NULL)::int AS "costedOrderCount"
      FROM "SalesOrder" so
      INNER JOIN "PurchaseOrder" po ON po.id = so."purchaseOrderId"
      INNER JOIN (SELECT "salesOrderId", SUM(quantity)::int AS quantity FROM "SalesOrderItem" GROUP BY "salesOrderId") items ON items."salesOrderId" = so.id
      LEFT JOIN "SalesOrderCost" cost ON cost."salesOrderId" = so.id
      WHERE so.status = 'ACTIVE'
      ${orderDateCondition}
      GROUP BY po."productName"
      ORDER BY COALESCE(SUM(so.total), 0) DESC, po."productName" ASC
      LIMIT 10
    `),
    prisma.$queryRaw<AnalyticsCustomerRow[]>(Prisma.sql`
      SELECT COALESCE(c."companyName", c.name) AS "customerName", COUNT(*)::int AS "orderCount", COALESCE(SUM(so.total), 0)::text AS revenue
      FROM "SalesOrder" so
      INNER JOIN "Opportunity" o ON o.id = so."opportunityId"
      INNER JOIN "Customer" c ON c.id = o."customerId"
      WHERE so.status = 'ACTIVE'
      ${orderDateCondition}
      GROUP BY c.id, c."companyName", c.name
      ORDER BY "orderCount" DESC, revenue DESC, "customerName" ASC
      LIMIT 10
    `),
    prisma.$queryRaw<AnalyticsPicRow[]>(Prisma.sql`
      SELECT
        u.name AS "picName",
        COUNT(DISTINCT o.id)::int AS "leadCount",
        COUNT(DISTINCT so.id)::int AS "dealCount",
        COALESCE(SUM(so.total), 0)::text AS revenue
      FROM "AppUser" u
      INNER JOIN "Opportunity" o ON o."salesPicId" = u.id
      LEFT JOIN "SalesOrder" so ON so."opportunityId" = o.id AND so.status = 'ACTIVE' ${orderDateCondition}
      WHERE u.role = 'ADMIN_CUSTOMER' AND u."isActive" = true
      ${report.start && report.end ? Prisma.sql`AND o."createdAt" >= ${report.start} AND o."createdAt" < ${report.end}` : Prisma.empty}
      AND o."brand" = ${brand}::"Brand"
      GROUP BY u.id, u.name
      ORDER BY revenue DESC, "leadCount" DESC, "picName" ASC
    `),
    prisma.opportunity.count({ where: { stage: { in: ["LEAD_BARU", "FOLLOW_UP", "NEGOSIASI"] }, nextActionAt: { lt: new Date() } } }),
    prisma.opportunity.count({ where: { stage: { in: ["LEAD_BARU", "FOLLOW_UP", "NEGOSIASI"] }, nextActionAt: { gte: jakartaDayBounds().start, lt: jakartaDayBounds().tomorrow } } }),
  ]);

  const funnel = [
    ["Lead", leadCount], ["Chat", chatCount], ["Follow-up", followUpCount], ["Quotation", quotationCount],
    ["Negosiasi", negotiationCount], ["DP", dpCount], ["Sales Order", orderCount], ["Lunas", paidOrderCount],
  ].map(([label, count]) => ({ label: String(label), count: Number(count), conversion: leadCount ? calculateConversionRate(Number(count), leadCount) : 0 }));

  return {
    mode: report.mode,
    range: { from: report.range.from, to: report.range.to, label: report.range.label },
    periodLabel: analyticsReportLabel(report.mode, report.range.label),
    funnel,
    productRows,
    customerRows,
    picRows,
    followUp: { overdue: overdueFollowUps, dueToday: dueTodayFollowUps },
  };
}

export async function getSalesOrderDetail(salesOrderId: string) {
  await requireActor(CRM_VIEW_ROLES);
  return getPrismaClient().salesOrder.findUnique({
    relationLoadStrategy: "join",
    where: { id: salesOrderId },
    select: {
      id: true,
      salesOrderNo: true,
      purchaseOrderNo: true,
      invoiceNo: true,
      status: true,
      snapshotCustomerName: true,
      snapshotCompanyName: true,
      snapshotWhatsapp: true,
      snapshotEmail: true,
      snapshotInstagram: true,
      snapshotAddress: true,
      discountType: true,
      discountValue: true,
      discountNominal: true,
      subtotal: true,
      total: true,
      acceptedAt: true,
      createdAt: true,
      cancelledAt: true,
      cancelReason: true,
      opportunity: { select: { id: true, opportunityNo: true, title: true, stage: true } },
      invoice: {
        select: {
          id: true,
          revision: true,
          status: true,
        },
      },
      purchaseOrder: {
        select: {
          id: true,
          revision: true,
          productName: true,
          material: true,
          color: true,
          designNotes: true,
          sizes: { select: { size: true, quantity: true, position: true }, orderBy: { position: "asc" } },
        },
      },
      payment: {
        select: {
          id: true,
          kind: true,
          paidAt: true,
          initialAmount: true,
          outstandingAmount: true,
          terms: {
            select: { id: true, position: true, valueType: true, value: true, amount: true, dueAt: true, transactions: { where: { status: "ACTIVE" }, select: { id: true }, take: 1 } },
            orderBy: { position: "asc" },
          },
          transactions: {
            select: {
              id: true, paymentTermId: true, paymentMethodId: true, amount: true, paidAt: true, reference: true, note: true, status: true, version: true,
              paymentMethod: { select: { name: true } },
              voidedAt: true, voidReason: true, createdBy: { select: { name: true } }, voidedBy: { select: { name: true } },
            },
            orderBy: [{ paidAt: "desc" }, { createdAt: "desc" }],
          },
        },
      },
      createdBy: { select: { name: true } },
      cancelledBy: { select: { name: true } },
      items: {
        select: {
          id: true, position: true, productName: true, size: true, sleeveLength: true, description: true, quantity: true,
          unitPrice: true, grossAmount: true, discountAmount: true, profitAmount: true, total: true, subtotal: true,
        },
        orderBy: { position: "asc" },
      },
      productionWorkOrders: { select: { id: true, workOrderNo: true, itemName: true, status: true, currentStage: true }, orderBy: { createdAt: "asc" as const } },
    },
  });
}

export type PurchaseOrderListStatus = "all" | "DRAFT" | "AGREED" | "SUPERSEDED" | "CANCELLED";
export type InvoiceListStatus = "all" | "DRAFT" | "ISSUED" | "SUPERSEDED" | "CANCELLED";
export type InvoicePaymentStatus = "all" | "PAID" | "UNPAID" | "PARTIAL" | "NO_SALES_ORDER" | "PENDING_DP" | "PENDING_LUNAS" | "PENDING_DEPOSIT" | "UNSCHEDULED";
export type SalesOrderListStatus = "all" | "ACTIVE" | "CANCELLED";
export type SalesOrderInvoicePaymentFilter = "all" | "PAID" | "UNPAID";
export type SalesOrderWoFilter = "all" | "DONE" | "ONGOING" | "NONE";
export type PurchaseOrderListSort = "purchaseOrderNo" | "productName" | "customer" | "status" | "createdAt" | "deadline";
export type InvoiceListSort = "invoiceNo" | "customer" | "purchaseOrderNo" | "status" | "total" | "createdAt";
export type SalesOrderListSort = "salesOrderNo" | "customer" | "purchaseOrderNo" | "invoiceNo" | "status" | "total" | "acceptedAt";

function purchaseOrderOrderBy(sort: PurchaseOrderListSort, direction: SortDirection) {
  const primary: Prisma.PurchaseOrderOrderByWithRelationInput = sort === "customer"
    ? { opportunity: { customer: { name: direction } } }
    : sort === "deadline"
      ? { deadline: { sort: direction, nulls: "last" } }
      : { [sort]: direction };
  return [primary, { id: "asc" as const }];
}

function invoiceOrderBy(sort: InvoiceListSort, direction: SortDirection) {
  if (sort === "customer") {
    return [
      { snapshotCompanyName: { sort: direction, nulls: direction === "asc" ? "first" as const : "last" as const } },
      { snapshotCustomerName: direction },
      { id: "asc" as const },
    ] satisfies Prisma.InvoiceOrderByWithRelationInput[];
  }
  const primary: Prisma.InvoiceOrderByWithRelationInput = sort === "purchaseOrderNo"
    ? { purchaseOrder: { purchaseOrderNo: direction } }
    : { [sort]: direction };
  return [primary, { id: "asc" as const }];
}

function invoicePaymentWhere(paymentStatus: InvoicePaymentStatus) {
  if (paymentStatus === "PAID") {
    return {
      salesOrder: {
        is: {
          status: "ACTIVE",
          payment: { is: { outstandingAmount: 0 } },
        },
      },
    } satisfies Prisma.InvoiceWhereInput;
  }

  if (paymentStatus === "UNPAID") {
    return {
      salesOrder: {
        is: {
          status: "ACTIVE",
          payment: { is: { outstandingAmount: { gt: 0 } } },
        },
      },
    } satisfies Prisma.InvoiceWhereInput;
  }

  if (paymentStatus === "NO_SALES_ORDER") {
    return {
      OR: [
        { salesOrder: null },
        { salesOrder: { is: { status: "CANCELLED" } } },
      ],
    } satisfies Prisma.InvoiceWhereInput;
  }

  return {};
}

function salesOrderInvoicePaymentWhere(invoicePayment: SalesOrderInvoicePaymentFilter) {
  if (invoicePayment === "PAID") {
    return {
      payment: { is: { outstandingAmount: 0 } },
    } satisfies Prisma.SalesOrderWhereInput;
  }

  if (invoicePayment === "UNPAID") {
    return {
      OR: [
        { payment: { is: { outstandingAmount: { gt: 0 } } } },
        { payment: null },
      ],
    } satisfies Prisma.SalesOrderWhereInput;
  }

  return {};
}

const WO_DONE_CONDITION: Prisma.ProductionWorkOrderWhereInput = { OR: [{ status: "COMPLETED" }, { currentStage: "SELESAI" }] };

function salesOrderWoWhere(woStatus: SalesOrderWoFilter) {
  if (woStatus === "DONE") {
    // Punya WO dan semuanya selesai.
    return {
      AND: [
        { productionWorkOrders: { some: {} } },
        { productionWorkOrders: { every: WO_DONE_CONDITION } },
      ],
    } satisfies Prisma.SalesOrderWhereInput;
  }

  if (woStatus === "ONGOING") {
    return {
      productionWorkOrders: {
        some: {
          status: { not: "COMPLETED" },
          currentStage: { not: "SELESAI" },
        },
      },
    } satisfies Prisma.SalesOrderWhereInput;
  }

  if (woStatus === "NONE") {
    return {
      productionWorkOrders: { none: {} },
    } satisfies Prisma.SalesOrderWhereInput;
  }

  return {};
}

function salesOrderOrderBy(sort: SalesOrderListSort, direction: SortDirection) {
  const primary: Prisma.SalesOrderOrderByWithRelationInput = sort === "customer"
    ? { snapshotCustomerName: direction }
    : { [sort]: direction };
  return [primary, { id: "asc" as const }];
}

const getCachedPurchaseOrders = unstable_cache(
  async ({
    query,
    status,
    start,
    end,
    page,
    pageSize,
    sort,
    direction,
    brand,
  }: {
    query: string;
    status: PurchaseOrderListStatus;
    start: Date | null;
    end: Date | null;
    page: number;
    pageSize: number;
    sort: PurchaseOrderListSort;
    direction: SortDirection;
    brand: Brand;
  }) => {
    const normalizedQuery = query.trim().slice(0, 80);
    const where = {
      ...(status === "all" ? {} : { status }),
      ...(start && end ? { createdAt: { gte: start, lt: end } } : {}),
      ...(normalizedQuery ? {
        OR: [
          { productName: { contains: normalizedQuery, mode: "insensitive" as const } },
          { purchaseOrderNo: { contains: normalizedQuery, mode: "insensitive" as const } },
          { namaPO: { contains: normalizedQuery, mode: "insensitive" as const } },
          { namaPOPenjahit: { contains: normalizedQuery, mode: "insensitive" as const } },
          { customerReference: { contains: normalizedQuery, mode: "insensitive" as const } },
          { opportunity: { customer: { name: { contains: normalizedQuery, mode: "insensitive" as const } } } },
        ],
      } : {}),
    } satisfies Prisma.PurchaseOrderWhereInput;
    const prisma = brandScopedClient(getPrismaClient(), brand);
    const [items, total] = await Promise.all([
      prisma.purchaseOrder.findMany({
        where,
        select: {
          id: true,
          purchaseOrderNo: true,
          namaPO: true,
          namaPOPenjahit: true,
          productName: true,
          status: true,
          deadline: true,
          createdAt: true,
          opportunity: { select: { id: true, customer: { select: { name: true } } } },
          // Deposit desain dicatat langsung pada PO (sebelum invoice ada).
          depositRequired: true,
          deposit: { select: { amount: true, paidAt: true } },
          // Status upload desain: progres per produk + deadline PO per produk.
          items: { select: { id: true, name: true, deadline: true } },
          designTask: { select: { revisions: { select: { itemId: true } } } },
        },
        orderBy: purchaseOrderOrderBy(sort, direction),
        ...sliceArgs(page, pageSize),
      }),
      prisma.purchaseOrder.count({ where }),
    ]);
    return {
      items: items.map(({ deposit, designTask, items: purchaseOrderItems, ...item }) => {
        const revisionItemIds = new Set((designTask?.revisions ?? []).map((revision) => revision.itemId));
        // PO lama tanpa baris produk dihitung sebagai satu produk implisit (itemId kosong).
        const designItemIds = purchaseOrderItems.length ? purchaseOrderItems.map((purchaseOrderItem) => purchaseOrderItem.id) : [""];
        const designUploadedCount = designItemIds.filter((itemId) => revisionItemIds.has(itemId)).length;
        const designRevisionCount = designTask?.revisions.length ?? 0;
        return {
          ...item,
          depositPaid: deposit !== null,
          depositPaidAmount: deposit ? deposit.amount.toString() : null,
          depositPaidAt: deposit ? deposit.paidAt.toISOString() : null,
          designItemCount: designItemIds.length,
          designUploadedCount,
          designUploaded: designUploadedCount === designItemIds.length,
          designRevisionCount,
          itemDeadlines: purchaseOrderItems.map((purchaseOrderItem) => ({ name: purchaseOrderItem.name, deadline: purchaseOrderItem.deadline })),
        };
      }),
      total,
      pageCount: pageCountFor(total, pageSize),
    };
  },
  ["purchase-orders", "branded"],
  { tags: ["purchase-orders"], revalidate: 30 },
);

export async function getPurchaseOrders({
  query,
  status,
  start,
  end,
  page,
  pageSize,
  sort,
  direction,
}: {
  query: string;
  status: PurchaseOrderListStatus;
  start: Date | null;
  end: Date | null;
  page: number;
  pageSize: number;
  sort: PurchaseOrderListSort;
  direction: SortDirection;
}) {
  await requireActor(CRM_VIEW_ROLES);
  return getCachedPurchaseOrders({ query, status, start, end, page, pageSize, sort, direction, brand: await resolveRequestBrand() });
}

const getCachedInvoices = unstable_cache(
  async ({
    query,
    status,
    paymentStatus,
    start,
    end,
    page,
    pageSize,
    sort,
    direction,
    brand,
  }: {
    query: string;
    status: InvoiceListStatus;
    paymentStatus: InvoicePaymentStatus;
    start: Date | null;
    end: Date | null;
    page: number;
    pageSize: number;
    sort: InvoiceListSort;
    direction: SortDirection;
    brand: Brand;
  }) => {
    const normalizedQuery = query.trim().slice(0, 80);
    const where = {
      ...(status === "all" ? {} : { status }),
      ...invoicePaymentWhere(paymentStatus),
      ...(start && end ? { createdAt: { gte: start, lt: end } } : {}),
      ...(normalizedQuery ? {
        OR: [
          { invoiceNo: { contains: normalizedQuery, mode: "insensitive" as const } },
          { snapshotCustomerName: { contains: normalizedQuery, mode: "insensitive" as const } },
          { snapshotCompanyName: { contains: normalizedQuery, mode: "insensitive" as const } },
          { opportunity: { customer: { name: { contains: normalizedQuery, mode: "insensitive" as const } } } },
          { purchaseOrder: { purchaseOrderNo: { contains: normalizedQuery, mode: "insensitive" as const } } },
        ],
      } : {}),
    } satisfies Prisma.InvoiceWhereInput;
    const prisma = brandScopedClient(getPrismaClient(), brand);
    const [items, total] = await Promise.all([
      prisma.invoice.findMany({
        where,
        select: {
          id: true,
          invoiceNo: true,
          snapshotCustomerName: true,
          snapshotCompanyName: true,
          status: true,
          version: true,
          total: true,
          createdAt: true,
          opportunityId: true,
          opportunity: { select: { customer: { select: { name: true } } } },
          purchaseOrder: { select: { purchaseOrderNo: true } },
          salesOrder: { select: { status: true, payment: { select: { outstandingAmount: true, transactions: { where: { paymentTermId: null, status: "ACTIVE" }, select: { id: true }, take: 1 } } } } },
          pendingPayment: { select: { kind: true } },
        },
        orderBy: invoiceOrderBy(sort, direction),
        ...sliceArgs(page, pageSize),
      }),
      prisma.invoice.count({ where }),
    ]);
    return {
      items: items.map((item) => ({
        ...item,
        total: item.total.toString(),
        paymentStatus: item.salesOrder?.status === "ACTIVE"
          ? item.salesOrder.payment && item.salesOrder.payment.outstandingAmount.equals(0)
            ? "PAID" as const
            : item.salesOrder.payment && item.salesOrder.payment.transactions.length
              ? "PARTIAL" as const
              : "UNPAID" as const
          : item.status === "CANCELLED"
            ? "UNSCHEDULED" as const
            : item.pendingPayment?.kind === "DP"
            ? "PENDING_DP" as const
            : item.pendingPayment?.kind === "LUNAS"
              ? "PENDING_LUNAS" as const
              : item.pendingPayment?.kind === "DEPOSIT"
                ? "PENDING_DEPOSIT" as const
                : "UNSCHEDULED" as const,
      })),
      total,
      pageCount: pageCountFor(total, pageSize),
    };
  },
  ["invoices", "branded"],
  { tags: ["invoices"], revalidate: 30 },
);

export async function getInvoices({
  query,
  status,
  paymentStatus,
  start,
  end,
  page,
  pageSize,
  sort,
  direction,
}: {
  query: string;
  status: InvoiceListStatus;
  paymentStatus: InvoicePaymentStatus;
  start: Date | null;
  end: Date | null;
  page: number;
  pageSize: number;
  sort: InvoiceListSort;
  direction: SortDirection;
}) {
  await requireActor(CRM_VIEW_ROLES);
  return getCachedInvoices({ query, status, paymentStatus, start, end, page, pageSize, sort, direction, brand: await resolveRequestBrand() });
}

const getCachedSalesOrders = unstable_cache(
  async ({ query, status, invoicePayment, woStatus, start, end, page, pageSize, sort, direction, brand }: {
    query: string; status: SalesOrderListStatus; invoicePayment: SalesOrderInvoicePaymentFilter; woStatus: SalesOrderWoFilter; start: Date | null; end: Date | null; page: number; pageSize: number; sort: SalesOrderListSort; direction: SortDirection; brand: Brand;
  }) => {
    const normalizedQuery = query.trim().slice(0, 80);
    const where = {
      ...(status === "all" ? {} : { status }),
      ...salesOrderInvoicePaymentWhere(invoicePayment),
      ...salesOrderWoWhere(woStatus),
      ...(start && end ? { acceptedAt: { gte: start, lt: end } } : {}),
      ...(normalizedQuery ? { OR: [
        { salesOrderNo: { contains: normalizedQuery, mode: "insensitive" as const } },
        { purchaseOrderNo: { contains: normalizedQuery, mode: "insensitive" as const } },
        { invoiceNo: { contains: normalizedQuery, mode: "insensitive" as const } },
        { snapshotCustomerName: { contains: normalizedQuery, mode: "insensitive" as const } },
        { snapshotCompanyName: { contains: normalizedQuery, mode: "insensitive" as const } },
      ] } : {}),
    } satisfies Prisma.SalesOrderWhereInput;
    const prisma = brandScopedClient(getPrismaClient(), brand);
    const [items, total] = await Promise.all([
      prisma.salesOrder.findMany({ where, select: { id: true, salesOrderNo: true, purchaseOrderNo: true, invoiceNo: true, snapshotCustomerName: true, snapshotCompanyName: true, status: true, total: true, acceptedAt: true, payment: { select: { outstandingAmount: true } }, productionWorkOrders: { select: { status: true, currentStage: true } } }, orderBy: salesOrderOrderBy(sort, direction), ...sliceArgs(page, pageSize) }),
      prisma.salesOrder.count({ where }),
    ]);
    return {
      items: items.map((item) => {
        const workOrders = item.productionWorkOrders;
        const isDone = (wo: (typeof workOrders)[number]) => wo.status === "COMPLETED" || wo.currentStage === "SELESAI";
        return {
          ...item,
          total: item.total.toString(),
          invoicePayment: item.payment && item.payment.outstandingAmount.equals(0)
            ? "PAID" as const
            : "UNPAID" as const,
          woStatus: !workOrders.length
            ? "NONE" as const
            : workOrders.every(isDone)
              ? "DONE" as const
              : "ONGOING" as const,
        };
      }),
      total,
      pageCount: pageCountFor(total, pageSize),
    };
  },
  ["sales-orders", "branded"],
  { tags: ["sales-orders"], revalidate: 30 },
);

export async function getSalesOrders({ query, status, invoicePayment, woStatus, start, end, page, pageSize, sort, direction }: {
  query: string; status: SalesOrderListStatus; invoicePayment: SalesOrderInvoicePaymentFilter; woStatus: SalesOrderWoFilter; start: Date | null; end: Date | null; page: number; pageSize: number; sort: SalesOrderListSort; direction: SortDirection;
}) {
  await requireActor(CRM_VIEW_ROLES);
  return getCachedSalesOrders({ query, status, invoicePayment, woStatus, start, end, page, pageSize, sort, direction, brand: await resolveRequestBrand() });
}

export async function getSalesOrderDocumentDetail(salesOrderId: string) {
  await requireActor(CRM_VIEW_ROLES);
  const order = await getPrismaClient().salesOrder.findUnique({
    where: { id: salesOrderId },
    select: { id: true, salesOrderNo: true, purchaseOrderNo: true, invoiceNo: true, status: true, snapshotCustomerName: true, snapshotCompanyName: true, total: true, acceptedAt: true, createdAt: true, cancelledAt: true, cancelReason: true, opportunity: { select: { id: true } }, items: { select: { id: true, productName: true, description: true, size: true, quantity: true, unitPrice: true, total: true }, orderBy: { position: "asc" } } },
  });
  return order ? { ...order, total: order.total.toString(), items: order.items.map((item) => ({ ...item, unitPrice: item.unitPrice.toString(), total: item.total.toString() })) } : null;
}

export async function getPurchaseOrderDetail(purchaseOrderId: string) {
  await requireActor(CRM_VIEW_ROLES);
  return getPrismaClient().purchaseOrder.findUnique({
    where: { id: purchaseOrderId },
    select: {
      id: true,
      purchaseOrderNo: true,
      namaPO: true,
      namaPOPenjahit: true,
      customerReference: true,
      productName: true,
      instansi: true,
      pola: true,
      garmentType: true,
      productCategory: { select: { name: true } },
      material: true,
      color: true,
      deadline: true,
      status: true,
      decorationMethods: true,
      designNotes: true,
      notes: true,
      createdAt: true,
      items: { select: { id: true, position: true, name: true, pola: true, baseColor: true, variationColor: true, garmentType: true, decorationMethods: true, deadline: true }, orderBy: { position: "asc" } },
      sizes: { select: { id: true, itemId: true, size: true, quantity: true }, orderBy: { position: "asc" } },
      attachments: { select: { id: true, originalName: true, contentType: true, sizeBytes: true }, orderBy: { createdAt: "asc" } },
      deposit: { select: { amount: true, paidAt: true, reference: true, note: true, proofFileName: true, proofMimeType: true, paymentMethod: { select: { name: true } }, createdBy: { select: { name: true } } } },
      opportunity: { select: { id: true, opportunityNo: true, customer: { select: { name: true, companyName: true } } } },
    },
  }).then((order) => order
    ? { ...order, deposit: order.deposit ? { ...order.deposit, amount: order.deposit.amount.toString() } : null }
    : order);
}

export async function getInvoiceDetail(invoiceId: string) {
  const actor = await requireActor(CRM_VIEW_ROLES);
  const prisma = getPrismaClient();
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      id: true,
      invoiceNo: true,
      snapshotCustomerName: true,
      snapshotCompanyName: true,
      status: true,
      discountType: true,
      discountValue: true,
      discountNominal: true,
      subtotal: true,
      totalDiscount: true,
      taxPercent: true,
      taxAmount: true,
      totalProfit: true,
      total: true,
      issuedAt: true,
      dueAt: true,
      notes: true,
      createdAt: true,
      purchaseOrderId: true,
      opportunity: { select: { id: true, opportunityNo: true, customer: { select: { name: true } } } },
      purchaseOrder: { select: { purchaseOrderNo: true, deadline: true, deposit: { select: { amount: true, paidAt: true, reference: true, note: true, proofFileName: true, proofMimeType: true, paymentMethod: { select: { name: true } } } } } },
      pendingPayment: { select: { kind: true, initialValueType: true, initialValue: true, initialAmount: true, initialDueAt: true, terms: { select: { id: true, position: true, amount: true, dueAt: true }, orderBy: { position: "asc" } } } },
      items: { select: { id: true, productName: true, size: true, description: true, quantity: true, unitPrice: true, discountType: true, discountPercent: true, discountAmount: true, subtotal: true, total: true, addons: { select: { label: true, description: true, unitAmount: true, qty: true }, orderBy: { position: "asc" } } }, orderBy: { position: "asc" } },
      addons: { select: { label: true, description: true, unitAmount: true, qty: true }, orderBy: { position: "asc" } },
      salesOrder: {
        select: {
          id: true,
          status: true,
          payment: {
            select: {
              kind: true,
              initialValueType: true,
              initialValue: true,
              initialAmount: true,
              initialDueAt: true,
              outstandingAmount: true,
              transactions: {
                where: { paymentTermId: null, isDeposit: false, status: "ACTIVE" },
                select: { id: true, version: true, amount: true, paidAt: true, reference: true, note: true, paymentMethodId: true, proofPath: true, proofMimeType: true, paymentMethod: { select: { name: true } } },
                take: 1,
              },
              terms: {
                select: {
                  id: true,
                  position: true,
                  amount: true,
                  dueAt: true,
                  transactions: {
                    where: { status: "ACTIVE" },
                    select: { id: true, version: true, amount: true, paidAt: true, reference: true, note: true, paymentMethodId: true, proofPath: true, proofMimeType: true, paymentMethod: { select: { name: true } } },
                    take: 1,
                  },
                },
                orderBy: { position: "asc" },
              },
            },
          },
        },
      },
    },
  });
  const paymentMethods = hasRole(actor.role, DEAL_ROLES)
    ? await prisma.paymentMethod.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: [{ position: "asc" }, { name: "asc" }] })
    : [];
  return invoice ? {
    ...invoice,
    discountValue: invoice.discountValue.toString(),
    discountNominal: invoice.discountNominal.toString(),
    subtotal: invoice.subtotal.toString(),
    totalDiscount: invoice.totalDiscount.toString(),
    taxPercent: invoice.taxPercent.toString(),
    taxAmount: invoice.taxAmount.toString(),
    totalProfit: invoice.totalProfit.toString(),
    total: invoice.total.toString(),
    // Rakit bidang datar saja: `deposit` (berisi Decimal) tidak boleh dilempar ke Client Component.
    purchaseOrder: {
      purchaseOrderNo: invoice.purchaseOrder.purchaseOrderNo,
      deadline: invoice.purchaseOrder.deadline,
      depositAmount: invoice.purchaseOrder.deposit?.amount.toString() ?? null,
      deposit: invoice.purchaseOrder.deposit ? {
        amount: invoice.purchaseOrder.deposit.amount.toString(),
        paidAt: invoice.purchaseOrder.deposit.paidAt.toISOString(),
        reference: invoice.purchaseOrder.deposit.reference,
        note: invoice.purchaseOrder.deposit.note,
        proofFileName: invoice.purchaseOrder.deposit.proofFileName,
        proofMimeType: invoice.purchaseOrder.deposit.proofMimeType,
        paymentMethod: invoice.purchaseOrder.deposit.paymentMethod,
      } : null,
    },
    items: invoice.items.map((item) => ({ ...item, unitPrice: item.unitPrice.toString(), discountPercent: item.discountPercent.toString(), discountAmount: item.discountAmount.toString(), total: item.total.toString(), subtotal: item.subtotal.toString(), addons: item.addons.map((addon) => ({ ...addon, unitAmount: addon.unitAmount.toString() })) })),
    addons: invoice.addons.map((addon) => ({ ...addon, unitAmount: addon.unitAmount.toString() })),
    canRecordPayment: hasRole(actor.role, DEAL_ROLES),
    paymentMethods,
    salesOrder: invoice.salesOrder?.payment ? {
      id: invoice.salesOrder.id,
      status: invoice.salesOrder.status,
      kind: invoice.salesOrder.payment.kind,
      initialValueType: invoice.salesOrder.payment.initialValueType,
      initialValue: invoice.salesOrder.payment.initialValue.toString(),
      initialAmount: invoice.salesOrder.payment.initialAmount.toString(),
      initialDueAt: invoice.salesOrder.payment.initialDueAt,
      outstandingAmount: invoice.salesOrder.payment.outstandingAmount.toString(),
      initialTransaction: invoice.salesOrder.payment.transactions[0] ? { ...invoice.salesOrder.payment.transactions[0], amount: invoice.salesOrder.payment.transactions[0].amount.toString() } : null,
      terms: invoice.salesOrder.payment.terms.map(({ transactions, amount, ...term }) => ({ ...term, amount: amount.toString(), transaction: transactions[0] ? { ...transactions[0], amount: transactions[0].amount.toString() } : null })),
    } : null,
    pendingPayment: invoice.pendingPayment ? { ...invoice.pendingPayment, initialValue: invoice.pendingPayment.initialValue.toString(), initialAmount: invoice.pendingPayment.initialAmount.toString(), terms: invoice.pendingPayment.terms.map((term) => ({ ...term, amount: term.amount.toString() })) } : null,
  } : null;
}

export type UserStatusFilter = "active" | "all" | "inactive";
export type UserSort = "createdAt" | "email" | "isActive" | "name" | "role";

export async function getUsers({
  query,
  role,
  status,
  page,
  pageSize,
  sort,
  direction,
}: {
  query: string;
  role: AppRole | "all";
  status: UserStatusFilter;
  page: number;
  pageSize: number;
  sort: UserSort;
  direction: SortDirection;
}) {
  const actor = await requireActor(USER_ADMIN_ROLES);
  const normalizedQuery = query.trim().slice(0, 120);
  const canManageDevelopers = actor.role === "DEVELOPER";
  const visibilityFilters: Prisma.AppUserWhereInput[] = canManageDevelopers ? [] : [{ role: { not: "DEVELOPER" } }];
  const roleFilters: Prisma.AppUserWhereInput[] = role === "all" ? [] : [{ role }];
  const where = {
    AND: [
      ...visibilityFilters,
      ...roleFilters,
    ],
    ...(normalizedQuery
      ? {
          OR: [
            { name: { contains: normalizedQuery, mode: "insensitive" as const } },
            { email: { contains: normalizedQuery, mode: "insensitive" as const } },
          ],
        }
      : {}),
    ...(status === "all" ? {} : { isActive: status === "active" }),
  } satisfies Prisma.AppUserWhereInput;
  const orderBy = [{ [sort]: direction }, { id: "asc" as const }] satisfies Prisma.AppUserOrderByWithRelationInput[];
  const prisma = getPrismaClient();
  const [items, total, activeTotal, allTotal] = await Promise.all([
    prisma.appUser.findMany({
      where,
      select: {
        id: true,
        authUserId: true,
        email: true,
        name: true,
        role: true,
        brand: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy,
      ...sliceArgs(page, pageSize),
    }),
    prisma.appUser.count({ where }),
    prisma.appUser.count({ where: { isActive: true, ...(canManageDevelopers ? {} : { role: { not: "DEVELOPER" as AppRole } }) } }),
    prisma.appUser.count({ where: canManageDevelopers ? {} : { role: { not: "DEVELOPER" as AppRole } } }),
  ]);
  return { items, total, activeTotal, allTotal, pageCount: pageCountFor(total, pageSize) };
}

type BusinessTrendRevenueRow = {
  month: number;
  revenue: string;
  txCount: number;
};

type BusinessTrendCompletedRow = {
  month: number;
  orderCount: number;
};

type BusinessTrendYearRow = {
  year: number;
};

export type BusinessTrendMonth = {
  month: number;
  label: string;
  revenue: string;
  transactionCount: number;
  completedOrders: number;
};

export type BusinessTrendData = {
  year: number;
  months: BusinessTrendMonth[];
  availableYears: number[];
  totalRevenue: string;
  totalTransactions: number;
  totalCompletedOrders: number;
};

const TREND_MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"] as const;

function normalizeTrendYear(value: unknown) {
  const year = typeof value === "string" ? Number.parseInt(value, 10) : typeof value === "number" ? value : NaN;
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error("INVALID_YEAR");
  }
  return year;
}

const getCachedBusinessTrendData = (year: number, brand: Brand) =>
  unstable_cache(
    async (): Promise<BusinessTrendData> => {
      const prisma = brandScopedClient(getPrismaClient(), brand);
      const [revenueRows, completedRows, yearRows] = await Promise.all([
        prisma.$queryRaw<BusinessTrendRevenueRow[]>(Prisma.sql`
          SELECT
            EXTRACT(MONTH FROM pt."paidAt" AT TIME ZONE 'Asia/Jakarta')::int AS month,
            COALESCE(SUM(pt."amount"), 0)::text AS revenue,
            COUNT(*)::int AS "txCount"
          FROM "PaymentTransaction" pt
          INNER JOIN "DealPayment" dp ON dp.id = pt."paymentId"
          INNER JOIN "SalesOrder" so ON so.id = dp."salesOrderId"
          WHERE pt."status" = 'ACTIVE'
            AND so."status" = 'ACTIVE'
            AND so."brand" = ${brand}::"Brand"
            AND EXTRACT(YEAR FROM pt."paidAt" AT TIME ZONE 'Asia/Jakarta') = ${year}
          GROUP BY 1
        `),
        prisma.$queryRaw<BusinessTrendCompletedRow[]>(Prisma.sql`
          SELECT
            EXTRACT(MONTH FROM COALESCE(w."completedAt", so."acceptedAt") AT TIME ZONE 'Asia/Jakarta')::int AS month,
            COUNT(DISTINCT so.id)::int AS "orderCount"
          FROM "SalesOrder" so
          INNER JOIN "DealPayment" dp ON dp."salesOrderId" = so.id
          INNER JOIN "ProductionWorkOrder" w ON w."salesOrderId" = so.id
          WHERE so."status" = 'ACTIVE'
            AND w."status" = 'COMPLETED'
            AND so."brand" = ${brand}::"Brand"
            AND dp."outstandingAmount" <= 0
            AND EXTRACT(YEAR FROM COALESCE(w."completedAt", so."acceptedAt") AT TIME ZONE 'Asia/Jakarta') = ${year}
          GROUP BY 1
        `),
        prisma.$queryRaw<BusinessTrendYearRow[]>(Prisma.sql`
          SELECT DISTINCT y.year AS year FROM (
            SELECT EXTRACT(YEAR FROM pt."paidAt" AT TIME ZONE 'Asia/Jakarta')::int AS year
            FROM "PaymentTransaction" pt
            INNER JOIN "DealPayment" dp ON dp.id = pt."paymentId"
            INNER JOIN "SalesOrder" so ON so.id = dp."salesOrderId"
            WHERE pt."status" = 'ACTIVE' AND so."brand" = ${brand}::"Brand"
            UNION
            SELECT EXTRACT(YEAR FROM COALESCE(w."completedAt", so."acceptedAt") AT TIME ZONE 'Asia/Jakarta')::int AS year
            FROM "SalesOrder" so
            INNER JOIN "ProductionWorkOrder" w ON w."salesOrderId" = so.id
            WHERE so."status" = 'ACTIVE' AND w."status" = 'COMPLETED' AND so."brand" = ${brand}::"Brand"
            UNION
            SELECT EXTRACT(YEAR FROM so."acceptedAt" AT TIME ZONE 'Asia/Jakarta')::int AS year
            FROM "SalesOrder" so WHERE so."status" = 'ACTIVE' AND so."brand" = ${brand}::"Brand"
          ) y WHERE y.year BETWEEN 2000 AND 2100 ORDER BY y.year DESC
        `),
      ]);

      const revenueByMonth = new Map(revenueRows.map((row) => [row.month, row]));
      const completedByMonth = new Map(completedRows.map((row) => [row.month, row.orderCount]));
      const months: BusinessTrendMonth[] = TREND_MONTH_LABELS.map((label, index) => {
        const month = index + 1;
        return {
          month,
          label,
          revenue: revenueByMonth.get(month)?.revenue ?? "0",
          transactionCount: revenueByMonth.get(month)?.txCount ?? 0,
          completedOrders: completedByMonth.get(month) ?? 0,
        };
      });

      const totalRevenue = months.reduce((sum, item) => sum.plus(item.revenue), new Prisma.Decimal(0)).toString();
      const totalTransactions = months.reduce((sum, item) => sum + item.transactionCount, 0);
      const totalCompletedOrders = months.reduce((sum, item) => sum + item.completedOrders, 0);
      const currentYear = new Date().getFullYear();
      const availableYears = [...new Set([...yearRows.map((row) => row.year), currentYear])].sort((a, b) => b - a);

      return { year, months, availableYears, totalRevenue, totalTransactions, totalCompletedOrders };
    },
    ["business-trend", String(year), brand],
    { tags: ["dashboard-trends"], revalidate: 60 },
  )();

export async function getBusinessTrendData(yearInput: unknown) {
  const actor = await requireActor(DASHBOARD_ROLES);
  if (!hasRole(actor.role, FINANCE_ROLES)) {
    throw new Error("UNAUTHORIZED");
  }
  return getCachedBusinessTrendData(normalizeTrendYear(yearInput), await resolveRequestBrand());
}
