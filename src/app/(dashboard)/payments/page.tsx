'use client'

import { useState } from 'react'
import { Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/hooks/use-auth'
import { hasMinRole } from '@/lib/auth/roles'
import { CoursesManager } from '@/components/payments/courses-manager'
import { PaymentsOverview } from '@/components/payments/payments-overview'
import { PaymentsTracker } from '@/components/payments/payments-tracker'

export default function PaymentsPage() {
  const { accountRole } = useAuth()
  const [tab, setTab] = useState<'overview' | 'tracker' | 'courses'>('overview')
  const canManage = !!accountRole && hasMinRole(accountRole, 'admin')

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div className="flex items-center gap-3">
        <Wallet className="size-5" />
        <h1 className="text-xl font-semibold">Payments</h1>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant={tab === 'overview' ? 'default' : 'outline'} onClick={() => setTab('overview')}>
            Overview
          </Button>
          <Button size="sm" variant={tab === 'tracker' ? 'default' : 'outline'} onClick={() => setTab('tracker')}>
            Tracker
          </Button>
          <Button size="sm" variant={tab === 'courses' ? 'default' : 'outline'} onClick={() => setTab('courses')}>
            Courses &amp; plans
          </Button>
        </div>
      </div>
      {tab === 'overview' && <PaymentsOverview />}
      {tab === 'tracker' && <PaymentsTracker />}
      {tab === 'courses' && <CoursesManager canManage={canManage} />}
    </div>
  )
}
